# 08: `frontend:status` shows what's running

**What to build:** `npm run frontend:status` tells you what a frontend is actually running: the image URI with its commit SHA, the platform (with a warning when it is still the Node.js platform, which needs destroying and redeploying per 05), and its `REP_TYPE`, alongside the URL and sign-in settings it already shows.

**Blocked by:** 05, 07

**Status:** ready-for-agent

- [ ] Status prints the running image URI and commit SHA
- [ ] Status prints the platform
- [ ] A Node.js-platform frontend gets a warning with destroy-and-redeploy guidance
- [ ] Status prints `REP_TYPE` (from the tag or the environment)
- [ ] Works for a frontend without some of these values (older environment) without crashing
- [ ] Tests and docs updated
