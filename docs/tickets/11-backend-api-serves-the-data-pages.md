# 11: Backend API serves what the data pages need

**What to build:** A backend's AppSync API (the `GraphQLApiUrl` of its Api stack) answers every query the item, collection and browse pages need, so a frontend can read its own backend instead of the legacy API (12).

Two gaps today, found against `dev` on 2026-12-07:

- **Search is broken.** Every OpenSearch-backed query (`fulltextArchives`, `fulltextCollections`, `searchObjects`) fails, with or without a filter, with `Unsupported element '$[params][query]' inside params.` The request built in `infra/lib/appsync/resolvers.ts` passes `params: { query: { ignore_unavailable: 'true' }, body }`. AppSync's OpenSearch request takes `params.queryString` (with `headers` and `body`), not `params.query`. DynamoDB queries (`listArchives`, `siteBySiteId`, `getCollection`) work.
- **No collection map.** The schema leaves out `Collectionmap` on purpose, and the Data stack makes no `Collectionmap-<env>` table. The collection page's "Collection organization" tree (`getCollectionMap`) reads `getCollectionmap(id).map_object` from the legacy API. Decide here: add a `Collectionmap` table, its data and a `getCollectionmap` query to the backend, or build the tree in the app from `parent_collection` (and say what that costs per page view).

**Blocked by:** None (can start immediately)

**Status:** done (all boxes verified on `dev` after the Api stack redeploy; see Verification)

- [x] The OpenSearch resolvers send `params.queryString`; a test checks the request they build
- [x] `fulltextArchives` with a `custom_key` + `item_category` + `visibility` filter returns the item on `dev`
- [x] `fulltextCollections` and `searchObjects` return results on `dev`
- [x] The collection-map decision is recorded here, and a collection page's tree can be built from the backend
- [x] `dev`'s search index holds the `Archive-dlpnext-dev` items (e.g. `ark:/53696/61aa0714`, "Topical Outline for Philadelphia Speech, undated"); if the counts differ much from the table's, say why
- [x] The schema's header comment matches what the API now serves

## Collection-map decision

**Build the tree in the app; add no `Collectionmap` table or query.**

Each collection's `heirarchy_path` lists its ancestors' ids, top-level first, ending with its own id (checked on all 69 items of `Collection-dlpnext-dev`), and `parent_collection[0]` is its direct parent. So a top-level collection's tree is every collection whose `heirarchy_path` holds the top-level id:

```graphql
fulltextCollections(
  filter: {
    heirarchy_path: { eq: $topLevelId }   # eq and matchPhrase both work; see "Exact-value filters" below
    collection_category: { eq: $repType }
    visibility: { eq: true }
  }
  limit: 1000
) { items { id title custom_key parent_collection heirarchy_path } }
```

The app nests each result under `parent_collection[0]` (or the next-to-last `heirarchy_path` entry), with `name` = `title`, then sorts as `sortTree` does today. `collectionmap_id` is no longer needed.

- **Cost:** one OpenSearch search per collection page view instead of one DynamoDB `GetItem`. It returns the top-level collection's sub-collections only (the largest tree on `dev` today has 13 collections), so it's a small, fast query on a domain the page already searches for its items.
- **Why not a table:** the maps would need their data copied from the Amplify tables and a process to rebuild them whenever a collection changes, and the copies go stale. The legacy `dev` map for "Christiansburg Institute Digital Archive" lists 7 sub-collections; `Collection-dlpnext-dev` has 12.

## Verification (2026-12-07)

- `params.queryString` fix: `infra/test/resolvers.test.ts` checks the request has only `queryString` and `body`, with `ignore_unavailable`. All infra tests and `tsc` pass. Before the fix, `fulltextArchives` on the `dev` API failed with `Unsupported element '$[params][query]' inside params.`, as reported.
- The fix was first tested only offline (`appsync:EvaluateCode` isn't allowed for `vtdlp-whunter-workload`). `DlpAccessNext-dev-Api` was then redeployed (`UPDATE_COMPLETE` 2026-12-07 20:18 UTC); the results below are from the `dev` API (`GraphQLApiUrl` `https://g5wlwdnfzrfi7diltnnk5xho6i.appsync-api.us-east-1.amazonaws.com/graphql`, IAM auth, requests SigV4-signed as `vtdlp-whunter-workload`).
- **Search index vs table (queried directly, read-only):** `archive` holds 10489 documents, `Archive-dlpnext-dev` 10492 items; `collection` and `Collection-dlpnext-dev` both 69. `ark:/53696/61aa0714` ("Topical Outline for Philadelphia Speech, undated", `item_category` `federated`) is indexed. The 3 missing items ("At Home in the Woods", "When the Stars Begin to Fall", "Being Home") are the only items whose `alt_text` is a plain string rather than JSON: the schema types it `AWSJSON`, which is mapped as an object, so OpenSearch rejects them. Fix the data (store `alt_text` as JSON) or change the mapping, then resync them by id (`docs/opensearch-streaming.md`). Those items may also fail to serialize as `AWSJSON` from the DynamoDB queries.

### On `dev` after the redeploy (2026-12-07)

- **`fulltextArchives`:** `filter: { custom_key: { eq: "ark:/53696/61aa0714" }, item_category: { eq: "federated" }, visibility: { eq: true } }` returns total 1: "Topical Outline for Philadelphia Speech, undated" (`c84941b7-…`, `heirarchy_path` `[ba09dcae-…, 18c4105e-…]`). The same with `custom_key: { matchPhrase: … }` returns the same item. No errors.
- **`fulltextCollections`:** with no filter and `limit: 1000`, total 69, all 69 returned (as the table and index hold). **`searchObjects`:** no filter returns `Archive` items; `allFields: "Philadelphia speech"` + `visibility` true returns 4 archives (the two outlines and their photocopies); `allFields: "Christiansburg"` + `collection_category` `federated` returns 13, as `Collection` items. So it returns both types.
- **Collection tree (Christiansburg):** `fulltextCollections(filter: { heirarchy_path: { eq: "ba09dcae-e2aa-47e1-9a23-a0e0a97fbb0e" }, collection_category: { eq: "federated" }, visibility: { eq: true } }, limit: 1000)` returns 13: the top-level "Christiansburg Institute Digital Archive" itself and its 12 sub-collections (Archie Rollins, Christiansburg Industrial Institute Printing, Edgar A. Long, Edwards Family, Evelyn Young, Gary Harkrader, Gladys Sokolow, John F. Banks, Johnson Family, School Annuals, Tillman R. Sease, William Smith). Nested under `parent_collection[0]`, every one hangs off the top-level collection, with no orphans, and `parent_collection[0]` equals the next-to-last `heirarchy_path` entry for all of them. `matchPhrase` gives the same 13. The app must drop the top-level collection from the results (or use it as the root). `dev` has no collection deeper than one level (44 collections have a 1-entry `heirarchy_path`, 25 have 2), so multi-level nesting couldn't be tried on real data.
- **Totals cap at 10000:** `fulltextArchives` with no filter, and `searchObjects` with none, report `total` 10000, though the index holds 10489 archives. The resolver doesn't set `track_total_hits`, so OpenSearch stops counting at 10000. Only unfiltered (or very broad) searches are affected; 12's browse page should not show that number as exact (or the resolver should set `track_total_hits: true`).

### Exact-value filters (for 12)

**`eq` works through AppSync on `custom_key` and `heirarchy_path`, and is exact.** The prediction below (that `eq` would match nothing on these analyzed fields) was wrong: `eq` behaves as an exact match on the whole value, as a `term` on `.keyword` would, not as the `term` on the analyzed field the AWS docs' example suggests. (The query DSL AppSync generated wasn't inspected; this is from the results.) Results on `dev` (`fulltextArchives`, totals):

| filter | `eq` | `matchPhrase` |
|---|---|---|
| `custom_key` `ark:/53696/61aa0714` | 1 | 1 |
| `custom_key` `ark:/53696` (prefix) | 0 | not run |
| `custom_key` `61aa0714` (last token) | 0 | 1 |
| `heirarchy_path` `18c4105e-cc0b-4625-bedd-b0e5c5fb0056` (full UUID) | 199 | 199 |
| `heirarchy_path` `18c4105e` (first token) | 0 | 199 |
| `heirarchy_path` `ba09dcae-e2aa-47e1-9a23-a0e0a97fbb0e` (Christiansburg) | 360 | 360 |

So for 12: use `eq` for `custom_key` and `heirarchy_path` (exact match on the whole value, or on any one entry of the `heirarchy_path` list). `matchPhrase` also finds full values but would match a partial token run too (e.g. `61aa0714` alone), so it is looser than wanted for ids; it is safe for full ARKs and UUIDs in practice.

Before the redeploy, the finding was:

`util.transform.toElasticsearchQueryDSL` turns `eq` into a `term` query on the bare field name (AWS docs' example: `"title": {"eq": "hihihi"}` gives `{"term": {"title": "hihihi"}}`). Our string fields are analyzed `text` with a `.keyword` subfield. Run directly against `dev`'s `archive` index, `term` on `custom_key` = `ark:/53696/61aa0714` (+ `item_category` `federated` + `visibility` true) found **0** documents; the same on `custom_key.keyword` found the item. So after the redeploy, `eq` on multi-token values (ARKs, UUIDs in `heirarchy_path`) will most likely match nothing, while single-token values (`item_category`, `collection_category`) and booleans work. Not confirmed through AppSync itself (no deploy, no `EvaluateCode`). For 12: use `matchPhrase` for `custom_key` and `heirarchy_path`, as `getCollectionDetails` already does for `custom_key`, and confirm on `dev` once the Api stack is redeployed. If exact `eq` semantics are wanted instead, the resolver would have to point `term` clauses on string fields at `.keyword`.
