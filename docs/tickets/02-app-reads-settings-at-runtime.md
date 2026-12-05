# 02: App reads its settings at runtime

**What to build:** One build of the app works against any backend or site by changing environment variables only. The `NEXT_PUBLIC_*` variables, which Next.js bakes in at build time, become server-only runtime names: `AWS_APPSYNC_GRAPHQL_ENDPOINT`, `AWS_APPSYNC_API_KEY`, `REP_TYPE`, `FEEDBACK_API_ENDPOINT` (the `RIGHTS_APPSYNC_*` pair is already server-only). The Feedback form, a client component, gets its endpoint as a prop from its server page. Any other client-side reader found is handled the same way. `npm run dev:aws` reads its values from a new per-account JSON secret, `dlpnext/app-settings`, replacing `ci/dlp-access-next/deploy-app-secrets`. That secret is created by hand in the dev account (outside CDK, like the user pool) with the keys `AWS_APPSYNC_GRAPHQL_ENDPOINT`, `AWS_APPSYNC_API_KEY`, `RIGHTS_APPSYNC_GRAPHQL_ENDPOINT`, `RIGHTS_APPSYNC_API_KEY` and `FEEDBACK_API_ENDPOINT`.

Background: the AppSync API key is currently in the client bundle because it is a `NEXT_PUBLIC_` value; this ticket takes it out.

**Blocked by:** None (can start immediately)

**Status:** in-progress (code done; `dlpnext/app-settings` still to be created in the dev account, then `npm run dev:aws` checked)

- [x] No `NEXT_PUBLIC_` reads remain in `src/`
- [x] The built client bundle contains no AppSync API key or endpoint
- [x] The Feedback form submits to the endpoint passed from its server page
- [x] `REP_TYPE` still defaults to `federated` when unset or empty
- [ ] `dlpnext/app-settings` exists in the dev account with the five keys
- [ ] `npm run dev:aws` reads `dlpnext/app-settings` and the app loads data
- [x] One `next build`, started twice with different env values, uses each run's values
- [x] README/docs mention the new variable names and secret
