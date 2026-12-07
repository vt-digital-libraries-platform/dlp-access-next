# 05: `frontend:deploy` ships a container

**What to build:** `npm run frontend:deploy` runs the commit's Docker image on Elastic Beanstalk's "Docker running on 64bit Amazon Linux 2023" platform, instead of building Next.js on a Node.js instance.

- **Preflight, before anything changes:** Docker is installed and its daemon is running, and the account's `dlpnext` repository (03) exists. Each failure names what to do.
- **Image:** built from a `git archive` of HEAD extracted to a temp dir (not the working tree), with `--platform linux/amd64` to match the `t3` instances, tagged with the full commit SHA and pushed. If the tag is already in the repository the build is skipped.
- **Plan:** shows the image URI and whether it will be built or reused.
- **Bundle:** `Dockerrun.aws.json` v1 (image URI, container port 3000) plus `.ebextensions/` and `.platform/nginx/`, so the shared settings and the HTTPS redirect still apply. Version labels stay `<slug>-<short SHA>`.
- **Platform:** new environments are created on the newest version of the Docker AL2023 platform branch.
- **Health check:** the environment's health check path is `/api/health` (01), set in `.ebextensions`.
- **Existing Node.js frontends:** redeploying one is refused with a message to run `frontend:destroy` and deploy again (the URL stays the same; the Cognito client ID changes). No automatic migration.
- **Cleanup:** the prebuild hook goes. The bundle and ebextensions tests are rewritten to check the new bundle, not just deleted.

Data pages won't load until 06 wires in the app settings; the environment's health is green on `/api/health`.

**Blocked by:** 01, 03, 04

**Status:** ready-for-agent

- [x] Preflight refuses, before any change, when Docker isn't running or the repository is missing
- [x] The image is built from HEAD's `git archive`, not the working tree, as linux/amd64
- [x] Tagged with the full SHA; an existing tag skips the build
- [x] The plan shows the image URI and built/reused
- [x] The bundle holds `Dockerrun.aws.json`, `.ebextensions/` and `.platform/nginx/`
- [x] New environments use the newest Docker AL2023 platform version
- [ ] Health check path is `/api/health`; a new frontend reaches Ready/Green
- [ ] HTTP redirects to HTTPS on a deployed frontend
- [x] A redeploy over a Node.js-platform environment is refused with destroy-and-redeploy guidance
- [x] Prebuild hook removed; bundle tests rewritten for the new bundle
- [x] `docs/deployment.md` describes the Docker flow and prerequisites

Left for a human: the two unticked boxes need a real frontend on the Docker platform, which the agent couldn't create. The deploying credentials first need ECR permissions on `dlpnext` (`ecr:GetAuthorizationToken`, `ecr:DescribeImages` and the push actions; see `docs/deployment.md`), which the dev user lacks today. Then recreate the `local/eb-deploy` frontend from a branch with this tooling (`git switch -c local/eb-deploy whunter/feature/docker-deploy`, then from `infra/`: `npm run frontend:deploy -- --backend-env dev` to see the Node.js refusal, `npm run frontend:destroy -- --backend-env dev --branch local/eb-deploy`, and `npm run frontend:deploy -- --backend-env dev` again). Check it is Ready/Green on Docker, that `curl -sI http://local-eb-deploy.dlp-access-dev.dlp.cloud.lib.vt.edu/` answers 301 to `https://`, and that `/api/health` returns 200. Also check the instance's IMDS `HttpPutResponseHopLimit` is at least 2, or the container can't get the instance role's credentials with IMDSv1 disabled (it matters once data pages load, in 06).
