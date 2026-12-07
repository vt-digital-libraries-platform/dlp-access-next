# 04: Prefactor: frontend tooling without the EB CLI

**What to build:** `frontend:deploy` creates and redeploys frontends using only the `aws` CLI, still on today's Node.js platform and source bundle, so the Docker switch (05) only changes what is packaged. A redeploy builds the commit's bundle (as the first deploy already does), creates the application version if it doesn't exist, then calls `update-environment` with that label and waits for it. `ensureApplication` creates the shared `dlpnext` application with `create-application` when it is missing, instead of `eb init`; its lifecycle-policy logic is unchanged. Nothing writes `.elasticbeanstalk/config.yml`, and `eb` no longer needs to be installed.

Behaviour visible to the user does not change: same plan, same prompts, same refusals, same results.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [x] No `eb` command is run anywhere in the `frontend:*` tooling
- [x] A first deploy creates the application when missing, without `eb init`
- [x] A redeploy of a new commit creates its version and updates the environment
- [x] A redeploy of a commit already deployed reuses its version
- [x] A redeploy waits for the update to finish and reports status and health
- [x] Fake-runner tests updated; no test expects `eb` calls
- [x] Docs no longer list the EB CLI as a prerequisite
- [ ] A real redeploy of an existing dev frontend succeeds

Left for a human: the last box needs a real redeploy of an existing dev frontend (`npm run frontend:deploy -- --backend-env dev` from `infra/`, with the frontend's branch checked out at a new commit), which the agent couldn't run.
