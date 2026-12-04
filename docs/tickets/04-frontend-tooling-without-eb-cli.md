# 04: Prefactor: frontend tooling without the EB CLI

**What to build:** `frontend:deploy` creates and redeploys frontends using only the `aws` CLI, still on today's Node.js platform and source bundle, so the Docker switch (05) only changes what is packaged. A redeploy builds the commit's bundle (as the first deploy already does), creates the application version if it doesn't exist, then calls `update-environment` with that label and waits for it. `ensureApplication` creates the shared `dlpnext` application with `create-application` when it is missing, instead of `eb init`; its lifecycle-policy logic is unchanged. Nothing writes `.elasticbeanstalk/config.yml`, and `eb` no longer needs to be installed.

Behaviour visible to the user does not change: same plan, same prompts, same refusals, same results.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] No `eb` command is run anywhere in the `frontend:*` tooling
- [ ] A first deploy creates the application when missing, without `eb init`
- [ ] A redeploy of a new commit creates its version and updates the environment
- [ ] A redeploy of a commit already deployed reuses its version
- [ ] A redeploy waits for the update to finish and reports status and health
- [ ] Fake-runner tests updated; no test expects `eb` calls
- [ ] Docs no longer list the EB CLI as a prerequisite
- [ ] A real redeploy of an existing dev frontend succeeds
