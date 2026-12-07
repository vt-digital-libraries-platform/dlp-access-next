# 09: PR previews use the frontend CLI

**What to build:** PR previews are ordinary branch frontends, deployed and destroyed by the same tooling people run locally. Adding the `Deploy preview` label (or pushing to a PR that has it) runs `npm run frontend:deploy -- --yes --backend-env dev --branch <PR head ref>` from `infra/`, and the sticky PR comment gives the preview's URL, which is the branch slug's URL (not `pr-N-…`). Closing a labelled PR runs `npm run frontend:destroy -- --yes --backend-env dev --branch <PR head ref>`. The workflows no longer use the separate `dlp-access-next` EB app, the `dev-env-sc` template, the `dlp-access-next/dev` repository or hand-built Route 53 records.

**Blocked by:** 05, 06, 07, 12

**Status:** ready-for-agent

- [ ] Deploy workflow runs `frontend:deploy` with `--yes`, `--backend-env dev` and the head ref
- [ ] Triggered by labelling with `Deploy preview` and by pushes to a labelled PR
- [ ] The sticky comment shows the branch slug's URL
- [ ] The cleanup workflow runs `frontend:destroy` with `--yes` on close
- [ ] No references remain to the old EB app, template, repository or Route 53 step
- [ ] A labelled test PR gets a working preview with data; closing it removes the frontend
