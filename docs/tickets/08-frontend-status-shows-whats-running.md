# 08: `frontend:status` shows what's running

**What to build:** `npm run frontend:status` tells you what a frontend is actually running: the image URI with its commit SHA, the platform (with a warning when it is still the Node.js platform, which needs destroying and redeploying per 05), and its `REP_TYPE`, alongside the URL and sign-in settings it already shows.

**Blocked by:** 05, 07

**Status:** done

- [x] Status prints the running image URI and commit SHA
- [x] Status prints the platform
- [x] A Node.js-platform frontend gets a warning with destroy-and-redeploy guidance
- [x] Status prints `REP_TYPE` (from the tag or the environment)
- [x] Works for a frontend without some of these values (older environment) without crashing
- [x] Tests and docs updated

The commit comes from the running application version's description (`Docker image <SHA> of <branch>`, as `frontend:deploy` writes it). The image URI is built from it as `<account>.dkr.ecr.us-east-1.amazonaws.com/dlpnext:<SHA>`, with the account taken from the environment's ARN. That is the URI the deploy puts in `Dockerrun.aws.json`. The site row shows `REP_TYPE` as the app reads it, `federated` when it is unset or empty, and also the `dlpnext:rep-type` tag when the tag says something else. If the version can't be read (it isn't listed, or the credentials lack `elasticbeanstalk:DescribeApplicationVersions`), the image shows as unknown and the rest of the status still prints. The destroy-and-redeploy commands are now shared with the deploy's Node.js refusal, and that refusal's redeploy command now names `--branch`.

These boxes were verified with the fake-runner tests in `infra/test/frontend.test.ts`. Status was not run against a live frontend, because no AWS credentials were available. To check it by hand, from `infra/`, run `npm run frontend:status -- --branch whunter/test/iawa`. It should show the `6aaefce...` image, `64bit Amazon Linux 2023 v4.14.5 running Docker` and `iawa`.
