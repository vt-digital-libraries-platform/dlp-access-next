# 09: PR previews use the frontend CLI

**What to build:** PR previews are ordinary branch frontends, deployed and destroyed by the same tooling people run locally. Adding the `Deploy preview` label (or pushing to a PR that has it) runs `npm run frontend:deploy -- --yes --backend-env dev --branch <PR head ref>` from `infra/`, and the sticky PR comment gives the preview's URL, which is the branch slug's URL (not `pr-N-…`). Closing a labelled PR runs `npm run frontend:destroy -- --yes --backend-env dev --branch <PR head ref>`. The workflows no longer use the separate `dlp-access-next` EB app, the `dev-env-sc` template, the `dlp-access-next/dev` repository or hand-built Route 53 records.

**Blocked by:** 05, 06, 07, 12

**Status:** done

- [x] Deploy workflow runs `frontend:deploy` with `--yes`, `--backend-env dev` and the head ref
- [x] Triggered by labelling with `Deploy preview` and by pushes to a labelled PR
- [x] The sticky comment shows the branch slug's URL
- [x] The cleanup workflow runs `frontend:destroy` with `--yes` on close
- [x] No references remain to the old EB app, template, repository or Route 53 step
- [x] A labelled test PR gets a working preview with data; closing it removes the frontend

## Implementation (2026-12-08)

- **Workflows:** `.github/workflows/pr-preview-deploy.yaml` and `pr-preview-cleanup.yaml` check out the PR head SHA (a detached HEAD, as `--branch` needs), set up Node 24, `npm ci` in `infra/`, assume `AWS_ROLE_ARN` and run `frontend:deploy` / `frontend:destroy` with `--yes --backend-env dev --branch <head ref>`. Neither uses the old EB app, template, ECR repository or Route 53 secrets any more.
- **The URL:** `frontend:deploy` writes `app-url=<the frontend's URL>` to `$GITHUB_OUTPUT` after a successful deploy (`FrontendIO.setOutput`, tested in `infra/test/frontend.test.ts`), and the sticky comment shows it. A failed deploy turns the sticky comment into a link to the run.
- **Also:** only same-repository PRs get previews (a fork's branch could share a slug), and the two workflows share a per-branch concurrency group, so a destroy waits for a running deploy. `docs/deployment.md` has a "PR previews" section.
- **Not checked:** the workflows only parse as YAML; they weren't linted with actionlint and haven't run on GitHub.

**Left for a human (last box):** push this branch, open a test PR from a branch of this repository and add the `Deploy preview` label. Check that the run deploys `dlpnext-<slug>`, that the sticky comment links to `https://<slug>.dlp-access-dev.dlp.cloud.lib.vt.edu` and that the page shows data (e.g. `/item/61aa0714`). Then close the PR and check that the frontend is gone (`npm run frontend:status -- --branch <ref>` exits 1; `frontend:status` takes no `--backend-env`). The CI role may first need the `frontend:*` permissions (ECR push to `dlpnext`, etc.); ticket 10 records what that run shows.

## Live check (2026-12-11)

- PR #28 (labelled `Deploy preview`) deployed its preview from GitHub Actions. The CI role's permissions are enough for `frontend:deploy`.
- `https://whunter-feature-docker-deploy.dlp-access-dev.dlp.cloud.lib.vt.edu/` and `/item/61aa0714` return 200, and the item page shows dev data ("Topical Outline for Philadelphia Speech, undated").
- PR #28 was closed. Afterwards `whunter-feature-docker-deploy.dlp-access-dev.dlp.cloud.lib.vt.edu` no longer resolves (curl exit 6, `getent hosts` finds nothing), so the cleanup run removed at least the frontend's DNS record.
- `npm run frontend:status -- --branch whunter/feature/docker-deploy`, run with dev AWS credentials, reports `dlpnext-whunter-feature-docker-deploy isn't running`, so the Beanstalk environment is gone too, not just the DNS record.
- Side effect: the test PR's head was this branch, so closing it destroyed the frontend that ticket 12 was verified on. Redeploy it with `frontend:deploy` if it's still needed.
