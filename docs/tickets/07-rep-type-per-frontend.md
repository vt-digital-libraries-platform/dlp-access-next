# 07: `--rep-type` per frontend

**What to build:** Different frontends can serve different sites from the same image. `frontend:deploy` takes `--rep-type <site>` (default `federated`), shows it in the plan, sets it as the `REP_TYPE` environment variable when the environment is created, and records it as the `dlpnext:rep-type` tag. Like the other creation-time settings, a redeploy leaves it alone; to change it, destroy and redeploy the frontend.

**Blocked by:** 05

**Status:** done

- [x] `--rep-type` is accepted and validated (allowed tag characters, sensible length)
- [x] Default is `federated` when the option is left out
- [x] The plan shows the value before the prompt
- [x] A new environment gets `REP_TYPE` and the `dlpnext:rep-type` tag
- [x] A redeploy doesn't change `REP_TYPE`
- [x] A frontend created with a non-default value shows that site
- [x] Tests and `docs/deployment.md` updated

A redeploy that passes a different `--rep-type` from the environment's `dlpnext:rep-type` tag is refused before the prompt, with destroy-and-redeploy commands; leaving the option out keeps the frontend's site, and the plan shows it. A frontend created before this ticket has no tag and counts as `federated`. The value is lowercased, as the app reads it, and is limited to letters, digits and `_ . -`, 1 to 64 characters.

Verified on 2026-12-07 against `dlpnext-whunter-test-iawa`, created at `6aaefce` with `--rep-type iawa` on Docker AL2023 v4.14.5 (Ready/Green). It has `REP_TYPE=iawa` and the tag `dlpnext:rep-type=iawa`. `/about/metadata`, which reads the site record by `REP_TYPE`, shows the headline "IAWA", where the federated `local-eb-deploy` shows "Virginia Tech Digital Libraries". The home and browse pages are still placeholders, and don't read the site yet.
