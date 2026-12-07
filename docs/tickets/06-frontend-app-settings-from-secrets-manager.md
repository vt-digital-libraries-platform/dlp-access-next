# 06: Frontends get their app settings from Secrets Manager

**What to build:** A newly created frontend renders data from the legacy AppSync API. When the environment is created, each key of the account's `dlpnext/app-settings` secret (02) is injected as an environment variable through Beanstalk environment secrets, using a `<secret ARN>:<key>` reference. JSON-key extraction needs platform versions released on or after 13 Jan 2026; new environments get the newest version. The secret is under the `dlpnext/*` prefix the backend's instance role can already read, so the Api stack's grant doesn't change. `frontend:deploy` refuses, before any change, if the secret is missing or lacks a key. Like the other creation-time settings, a redeploy doesn't change these.

Beanstalk reads secrets only when an instance starts, so changing a value needs `RestartAppServer` or `UpdateEnvironment`. The docs should say so.

**Open risk to settle here:** the AWS docs don't say whether environment secrets reach the app container on the plain Docker platform. Confirm on a real deploy with `docker exec … env` on the instance. If they don't, the fallback is for the deploy tooling to read the endpoints and pass them as plain env vars. That doesn't help the API keys: decide how they get in before closing this ticket.

**Blocked by:** 02, 05

**Status:** in-progress

- [x] Creation sets all five keys as environment secrets by `ARN:key` reference
- [x] Preflight refuses when the secret is missing, naming the secret
- [x] Preflight refuses when a key is missing, naming the key
- [ ] Confirmed on a real instance that the values reach the container (or the decided fallback is in place)
- [ ] A new dev frontend renders item and collection pages with data
- [ ] The Feedback form posts to the configured endpoint
- [x] Docs cover creating the secret per account and refreshing values after a change

Left for a human: the three unticked boxes need a frontend created by this tooling, which the agent couldn't create. The preflight passes against the dev account's `dlpnext/app-settings` (five non-empty string keys; default KMS key), the instance role's `dlpnext/*` grant covers it (`cdk diff` of `DlpAccessNext-dev-Api`: no differences), and the newest Docker AL2023 platform (v4.14.5, Dec 2026) supports JSON-key extraction. The deploying credentials need `secretsmanager:GetSecretValue` on `dlpnext/app-settings`, which `vtdlp-whunter-workload` already has. To finish: on `local/eb-deploy`, from `infra/`, `npm run frontend:destroy -- --backend-env dev --branch local/eb-deploy`, then `npm run frontend:deploy -- --backend-env dev`. Check that its environment has the five `environmentsecrets` references (`aws elasticbeanstalk describe-configuration-settings --application-name dlpnext --environment-name dlpnext-local-eb-deploy --query "ConfigurationSettings[0].OptionSettings[?Namespace=='aws:elasticbeanstalk:application:environmentsecrets']"`), that an item page and a collection page at `https://local-eb-deploy.dlp-access-dev.dlp.cloud.lib.vt.edu` show data (which shows the values reached the container, as the app reads them only from its environment), and that submitting the Feedback form posts to `<FEEDBACK_API_ENDPOINT>/submit` (browser dev tools' network tab). If data pages are empty, the Docker platform isn't passing environment secrets to the container: check with `sudo docker exec $(sudo docker ps -q) printenv | cut -d= -f1` on the instance, and fall back to the deploy reading the endpoints into plain env vars and deciding how the API keys get in.
