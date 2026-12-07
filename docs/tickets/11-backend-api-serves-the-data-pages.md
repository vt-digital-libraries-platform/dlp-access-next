# 11: Backend API serves what the data pages need

**What to build:** A backend's AppSync API (the `GraphQLApiUrl` of its Api stack) answers every query the item, collection and browse pages need, so a frontend can read its own backend instead of the legacy API (12).

Two gaps today, found against `dev` on 2026-12-07:

- **Search is broken.** Every OpenSearch-backed query (`fulltextArchives`, `fulltextCollections`, `searchObjects`) fails, with or without a filter, with `Unsupported element '$[params][query]' inside params.` The request built in `infra/lib/appsync/resolvers.ts` passes `params: { query: { ignore_unavailable: 'true' }, body }`. AppSync's OpenSearch request takes `params.queryString` (with `headers` and `body`), not `params.query`. DynamoDB queries (`listArchives`, `siteBySiteId`, `getCollection`) work.
- **No collection map.** The schema leaves out `Collectionmap` on purpose, and the Data stack makes no `Collectionmap-<env>` table. The collection page's "Collection organization" tree (`getCollectionMap`) reads `getCollectionmap(id).map_object` from the legacy API. Decide here: add a `Collectionmap` table, its data and a `getCollectionmap` query to the backend, or build the tree in the app from `parent_collection` (and say what that costs per page view).

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] The OpenSearch resolvers send `params.queryString`; a test checks the request they build
- [ ] `fulltextArchives` with a `custom_key` + `item_category` + `visibility` filter returns the item on `dev`
- [ ] `fulltextCollections` and `searchObjects` return results on `dev`
- [ ] The collection-map decision is recorded here, and a collection page's tree can be built from the backend
- [ ] `dev`'s search index holds the `Archive-dlpnext-dev` items (e.g. `ark:/53696/61aa0714`, "Topical Outline for Philadelphia Speech, undated"); if the counts differ much from the table's, say why
- [ ] The schema's header comment matches what the API now serves
