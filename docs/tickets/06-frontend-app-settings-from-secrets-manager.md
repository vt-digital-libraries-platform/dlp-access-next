# 06: Frontends get their app settings from Secrets Manager

**What to build:** A newly created frontend renders data from the legacy AppSync API. When the environment is created, each key of the account's `dlpnext/app-settings` secret (02) is injected as an environment variable through Beanstalk environment secrets, using a `<secret ARN>:<key>` reference. JSON-key extraction needs platform versions released on or after 13 Jan 2026; new environments get the newest version. The secret is under the `dlpnext/*` prefix the backend's instance role can already read, so the Api stack's grant doesn't change. `frontend:deploy` refuses, before any change, if the secret is missing or lacks a key. Like the other creation-time settings, a redeploy doesn't change these.

Beanstalk reads secrets only when an instance starts, so changing a value needs `RestartAppServer` or `UpdateEnvironment`. The docs should say so.

**Open risk to settle here:** the AWS docs don't say whether environment secrets reach the app container on the plain Docker platform. Confirm on a real deploy with `docker exec … env` on the instance. If they don't, the fallback is for the deploy tooling to read the endpoints and pass them as plain env vars. That doesn't help the API keys: decide how they get in before closing this ticket.

**Blocked by:** 02, 05

**Status:** ready-for-agent

- [ ] Creation sets all five keys as environment secrets by `ARN:key` reference
- [ ] Preflight refuses when the secret is missing, naming the secret
- [ ] Preflight refuses when a key is missing, naming the key
- [ ] Confirmed on a real instance that the values reach the container (or the decided fallback is in place)
- [ ] A new dev frontend renders item and collection pages with data
- [ ] The Feedback form posts to the configured endpoint
- [ ] Docs cover creating the secret per account and refreshing values after a change
