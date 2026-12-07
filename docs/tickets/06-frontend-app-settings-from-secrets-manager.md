# 06: Frontends get their app settings from Secrets Manager

**What to build:** A newly created frontend renders data from the legacy AppSync API. When the environment is created, each key of the account's `dlpnext/app-settings` secret (02) is injected as an environment variable through Beanstalk environment secrets, using a `<secret ARN>:<key>` reference. JSON-key extraction needs platform versions released on or after 13 Jan 2026; new environments get the newest version. The secret is under the `dlpnext/*` prefix the backend's instance role can already read, so the Api stack's grant doesn't change. `frontend:deploy` refuses, before any change, if the secret is missing or lacks a key. Like the other creation-time settings, a redeploy doesn't change these.

Beanstalk reads secrets only when an instance starts, so changing a value needs `RestartAppServer` or `UpdateEnvironment`. The docs should say so.

**Open risk to settle here:** the AWS docs don't say whether environment secrets reach the app container on the plain Docker platform. Confirm on a real deploy with `docker exec … env` on the instance. If they don't, the fallback is for the deploy tooling to read the endpoints and pass them as plain env vars. That doesn't help the API keys: decide how they get in before closing this ticket.

**Blocked by:** 02, 05

**Status:** in-progress

- [x] Creation sets all five keys as environment secrets by `ARN:key` reference
- [x] Preflight refuses when the secret is missing, naming the secret
- [x] Preflight refuses when a key is missing, naming the key
- [x] Confirmed on a real instance that the values reach the container (or the decided fallback is in place)
- [x] A new dev frontend renders item and collection pages with data
- [ ] The Feedback form posts to the configured endpoint
- [x] Docs cover creating the secret per account and refreshing values after a change

Verified on 2026-12-07 against `dlpnext-local-eb-deploy`, recreated at `9b6b084` on Docker AL2023 v4.14.5 (Ready/Green). Its environment holds the five `dlpnext/app-settings` keys as `environmentsecrets` references by `ARN:key`. `/item/7m260s54` and `/collection/5z35tw59` show their titles from AppSync. The app reads those settings only from its environment, so environment secrets do reach the container on the plain Docker platform, and no fallback is needed.

**Scope change:** reading the legacy AppSync API was the wrong target. Frontends should read the backend chosen with `--backend-env`, which 11 and 12 do. 12 takes `AWS_APPSYNC_GRAPHQL_ENDPOINT` and `AWS_APPSYNC_API_KEY` out of this secret. The mechanism built here stays for the rights-statements and feedback settings. Until 12 lands, data pages show the legacy dev tables (`*-bxbkjhe235e3jcwcjcji5txvlm-vtdlpdev`), so an item that is only in the backend (e.g. `61aa0714`) shows 404.

Left for a human: the Feedback form box. Submit the form at `https://local-eb-deploy.dlp-access-dev.dlp.cloud.lib.vt.edu/feedback`, and check in the browser dev tools' network tab that it posts to `<FEEDBACK_API_ENDPOINT>/submit`.
