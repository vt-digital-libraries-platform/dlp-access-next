# 12: Data pages read the deploy's backend API

**What to build:** A frontend shows the data of the backend it was deployed against with `--backend-env`, not the legacy Amplify API. `frontend:deploy` already sets `APPSYNC_API_URL` to that backend's API, and the backend's instance role may already call it with IAM. But the data pages fetch through `src/app/_utils/fetchUtils/graphqlRequest.ts`, which sends the legacy API key to `AWS_APPSYNC_GRAPHQL_ENDPOINT`. Only the example pages use the IAM-signed client in `src/lib/appsync.ts`.

Found on 2026-12-07: `/item/61aa0714` on `local-eb-deploy` shows 404. The item is in `Archive-dlpnext-dev`, but the legacy dev API reads `Archive-bxbkjhe235e3jcwcjcji5txvlm-vtdlpdev`, which doesn't have it.

- **One client.** The fetch functions call the backend through the IAM-signed client and `APPSYNC_API_URL`. Keep one `graphqlRequest`. Its options (another endpoint, caching) still work for the rights-statements API, which keeps its own endpoint and API key.
- **Queries moved to the backend schema:** `searchArchives` becomes `fulltextArchives` (`getItemDetails`, `getCollectionItems`), and `searchCollections` becomes `fulltextCollections` (`getCollectionDetails`). `getCollection`, `listMetadataFields`, `siteBySiteId` and `fulltextCollections` (`getTopLevelCollections`) keep their names. Use `getCollectionMap` as 11 decided.
- **Settings:** `AWS_APPSYNC_GRAPHQL_ENDPOINT` and `AWS_APPSYNC_API_KEY` leave the app, `APP_SETTINGS_KEYS`, the deploy preflight, the README and `docs/deployment.md`. `dlpnext/app-settings` keeps `RIGHTS_APPSYNC_GRAPHQL_ENDPOINT`, `RIGHTS_APPSYNC_API_KEY` and `FEEDBACK_API_ENDPOINT`. Once every frontend is recreated, remove the two old keys from the secret in each account by hand.
- **Existing frontends** have the legacy keys as environment secrets, set at creation, and no reference to anything new. They keep working once the app ignores those keys, because `APPSYNC_API_URL` is already set. Say so in the docs; no migration is needed.
- **`npm run dev:aws`** takes the backend to read (default `dev`), and sets `APPSYNC_API_URL` from the SSM parameter `/dlp-access-next/<env>/graphql-api-url`. Requests are signed with the developer's own credentials; `vtdlp-whunter-workload` can call the dev API today.
- **Errors aren't 404s.** `getItemDetails` and `getCollectionDetails` return `null` both for a missing record and for a failed request, so a broken API shows "not found". A failed request should reach the error page (and the log), and only a missing record should give 404.

**Blocked by:** 11

**Status:** done except the last box (an existing frontend redeployed with this code); see Verification

- [x] No fetch function reads `AWS_APPSYNC_GRAPHQL_ENDPOINT` or `AWS_APPSYNC_API_KEY`; both are gone from `src/`, the preflight and the docs
- [x] Data pages call `APPSYNC_API_URL` with SigV4 signing; the rights statements still come from their own API
- [x] A failed AppSync request shows the error page, not a 404; a missing item or collection still shows 404
- [x] `npm run dev:aws` reads the chosen backend's API and the app loads data
- [x] Tests updated for the new queries, the preflight's three keys and the error handling
- [x] A frontend deployed with `--backend-env dev` shows `/item/61aa0714` ("Topical Outline for Philadelphia Speech, undated") and a collection page with its tree
- [ ] An existing frontend redeployed with this code reads its backend without being recreated

## Verification (2026-12-07)

- **One client:** `src/app/_utils/fetchUtils/graphqlRequest.ts` SigV4-signs requests to `APPSYNC_API_URL` (read per request), or, with `endpoint` and `apiKey`, calls that API with its key (rights statements, cached a day). `src/lib/appsync.ts` is gone; the example pages use the same client.
- **Tests:** the app now has `npm test` (vitest): the client (signing, API-key option, per-request URL, error messages) and `getItemDetails`, `getCollectionDetails`, `getCollectionMap`, `getCollectionItems` (queries, filters, the tree, null vs throw). `infra` tests check the preflight's three keys, with the two legacy keys still in the fake secret, and that only three references are set.
- **Backend schema fixes found on the way:** the backend's `fulltext*` `sort` takes one `Searchable*SortInput`, not a list. `Archive`, `Collection` and `Site` have no `updatedAt` (nothing used it), and `MetadataField` has no `isSystemGenerated`, `isSIPRequired`, `isFacetRequired`. Nor does `MetadataField-dlpnext-dev` (all 58 items checked), so the Metadata Guide's markers and their filters show nothing until the backend has that data. `custom_key` is matched with `eq`, as 11 found.
- **`npm run dev:aws` (default `dev`), signed as `vtdlp-whunter-workload`:** `/item/61aa0714` shows "Topical Outline for Philadelphia Speech, undated". `/collection/6997b595` (Christiansburg) shows its 360 items and a 13-entry tree (the top level and its 12 sub-collections, as in 11). `/collection/69773af0` (William Smith, a sub-collection) shows the same tree. `/item/zzzzzzzz` gives 404.
- **Errors:** `getItemDetails`, `getCollectionDetails` and `getCollectionItems` throw on a failed request (a broken API no longer shows an empty collection); only the collection tree still degrades to nothing. Signed requests aren't retried (aws4fetch's `AwsClient.fetch` retries up to 10 times and drops Next's `next` caching option, so the client signs with `sign()` and sends with `fetch`). With `APPSYNC_API_URL` pointing at a wrong path, `/item/61aa0714` and `/collection/6997b595` give 500 (the error page), and the log has `Couldn't fetch item 61aa0714` caused by `AppSync request failed: HTTP 404: … UnknownOperationException`.
- **Rights statements don't load, for a reason outside this ticket:** the `RIGHTS_APPSYNC_GRAPHQL_ENDPOINT` in `dlpnext/app-settings` doesn't resolve (`getaddrinfo ENOTFOUND jgerkru5gjblnabin6oghb5crm.appsync-api…`), so the item page shows the rights URI without its statement. Point the secret at a live rights API.
- **Deployed (2026-12-08):** `dlpnext-whunter-feature-docker-deploy`, created with `frontend:deploy --backend-env dev` at `a75fcf6` (Ready, Green). At `https://whunter-feature-docker-deploy.dlp-access-dev.dlp.cloud.lib.vt.edu`: `/item/61aa0714` shows "Topical Outline for Philadelphia Speech, undated"; `/collection/6997b595` shows 360 items and the 13-entry tree; `/collection/69773af0` (William Smith) shows 25 items and the same tree; `/item/zzzzzzzz` gives 404; `/browse` loads. So the instance role signs requests to the `dev` API.
- **Not done:** redeploying an existing frontend (one created before this ticket, with the legacy keys as environment secrets) with this code. The existing ones (`dlpnext-local-eb-deploy`, `dlpnext-whunter-feature-add-deployment`) belong to other branches, so this waits until one of those branches has this code.
