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

**Status:** ready-for-agent

- [ ] No fetch function reads `AWS_APPSYNC_GRAPHQL_ENDPOINT` or `AWS_APPSYNC_API_KEY`; both are gone from `src/`, the preflight and the docs
- [ ] Data pages call `APPSYNC_API_URL` with SigV4 signing; the rights statements still come from their own API
- [ ] A failed AppSync request shows the error page, not a 404; a missing item or collection still shows 404
- [ ] `npm run dev:aws` reads the chosen backend's API and the app loads data
- [ ] Tests updated for the new queries, the preflight's three keys and the error handling
- [ ] A frontend deployed with `--backend-env dev` shows `/item/61aa0714` ("Topical Outline for Philadelphia Speech, undated") and a collection page with its tree
- [ ] An existing frontend redeployed with this code reads its backend without being recreated
