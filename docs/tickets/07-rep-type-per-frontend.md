# 07: `--rep-type` per frontend

**What to build:** Different frontends can serve different sites from the same image. `frontend:deploy` takes `--rep-type <site>` (default `federated`), shows it in the plan, sets it as the `REP_TYPE` environment variable when the environment is created, and records it as the `dlpnext:rep-type` tag. Like the other creation-time settings, a redeploy leaves it alone; to change it, destroy and redeploy the frontend.

**Blocked by:** 05

**Status:** ready-for-agent

- [ ] `--rep-type` is accepted and validated (allowed tag characters, sensible length)
- [ ] Default is `federated` when the option is left out
- [ ] The plan shows the value before the prompt
- [ ] A new environment gets `REP_TYPE` and the `dlpnext:rep-type` tag
- [ ] A redeploy doesn't change `REP_TYPE`
- [ ] A frontend created with a non-default value shows that site
- [ ] Tests and `docs/deployment.md` updated
