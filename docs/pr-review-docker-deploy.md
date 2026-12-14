# Review: Docker deployment and PR-preview workflows

Branch `whunter/feature/docker-deploy` (HEAD `d8599a2`), reviewed as a PR against `main`: 49 commits, 77 files, +5956 / -1060.

**The change.** Frontends now run on the Elastic Beanstalk **Docker** platform. `frontend:deploy` builds an image from `git archive` of the commit and pushes it to a shared ECR repository (`DlpAccessNext-Shared`, deployed with `-c shared=true`). It then ships a small source bundle (`Dockerrun.aws.json` plus `.ebextensions` and `.platform/nginx`) and runs `update-environment` instead of `eb deploy`. The app reads its settings at runtime (`APPSYNC_API_URL`, `REP_TYPE`, `dlpnext/app-settings` through `environmentsecrets`), not from `NEXT_PUBLIC_*` build args. The PR-preview workflows no longer use their own EB, ECR and Route 53 shell steps. They now call `npm run frontend:deploy` and `npm run frontend:destroy` on the PR branch against the `dev` backend.

**Method.** I read the diff line by line, checked the behaviour the diff removes, and traced callers. No CLAUDE.md file exists in the repository. The commit messages and the diff follow the user-level rules (no attribution lines, no OneDrive paths). The findings were not verified by running anything.

## Findings

| # | Severity | Location | Summary |
|---|----------|----------|---------|
| 1 | important | `infra/lib/stacks/shared-stack.ts:42` | The ECR "newest 200 tagged" rule can delete the image a running frontend (for example, production) still uses |
| 2 | important (**fixed** in `bf41fb4`) | `.github/workflows/pr-preview-deploy.yaml:19` | The workflow-level concurrency group is taken by runs whose job is skipped, which can cancel a pending real deploy |
| 3 | important | `.github/workflows/pr-preview-cleanup.yaml:58` | Closing a PR destroys whatever frontend has the branch's slug, even when other users still need it |
| 4 | important (check) | `infra/lib/stacks/shared-stack.ts:34` | The "expire untagged after a day" rule may delete the platform manifest under a tagged image index |
| 5 | pre_existing | `.github/workflows/pr-preview-deploy.yaml:6` | No `reopened` trigger, and nothing checks that the PR is still open |
| 6 | nit | `infra/lib/frontend/image.ts:275` | `--provenance` and `--sbom` need BuildKit/buildx, which `checkDocker` doesn't check for |
| 7 | nit | `Dockerfile:1` | The base image moved from pinned `node:22.14-alpine` to the floating `node:24-alpine` |

### 1. A frontend left alone can lose its image (important)

`infra/lib/stacks/shared-stack.ts:42`. The repository keeps only the newest `MAX_APPLICATION_VERSIONS` (200) tagged images across every branch. Each preview push and each local deploy of a new commit adds one. A frontend that isn't redeployed for 200 pushes, such as production, keeps running a version whose image ECR has expired. The comment in `config/web.ts` admits this. However, `.ebextensions` turns on weekly managed platform updates, and any instance replacement (scaling, a health replacement, a platform update) has to pull the image again. That pull fails with a "manifest unknown" error, so the environment goes down without warning.

**Fix:** protect images that are in use. Options: keep production tags under their own prefix, run a separate rule that expires only preview tags, or have `frontend:deploy` re-tag the running image. Also consider a much higher count, or expiring by age only for preview tags.

### 2. A skipped run can cancel a pending deploy (important, fixed)

`.github/workflows/pr-preview-deploy.yaml:19` (and `pr-preview-cleanup.yaml:19`). Concurrency is set at the workflow level and keyed only on `head.ref`. Every `pull_request` event therefore joins the group before the job `if` is checked. That includes `labeled` events for other labels, PRs without the label, and fork PRs whose branch has the same name (`main`, `patch-1`). GitHub keeps at most one pending run per group and cancels the older one. Example: a deploy of commit A is running and a deploy of B is pending. Someone adds the label "needs review". That run's job is skipped, but it replaces the pending deploy of B, so B is never deployed.

**Fix:** move `concurrency:` into the job, so a skipped job never takes the group. Also add `github.event.pull_request.head.repo.full_name` to the group key.

**Fixed in `bf41fb4`:** both workflows now set `concurrency:` on the job, with the group `pr-preview-<head repo full name>-<head ref>`. `docs/deployment.md` ("PR previews") describes the change.

### 3. PR-close cleanup can destroy a frontend other users still need (important)

`.github/workflows/pr-preview-cleanup.yaml:58` together with `infra/lib/frontend/destroy.ts` (`checkBackend`). A preview is now "the branch's ordinary frontend". `frontend:destroy` deliberately ignores a different branch tag ("it shares the slug"). So when a labelled PR closes, the workflow destroys:

- (a) the frontend a developer deployed by hand for that branch on `dev`;
- (b) the preview of another open PR from the same head branch (for example, one branch PR'd into two bases);
- (c) the frontend of a different branch whose name gives the same slug (`feature/foo` and `feature-foo`).

The old workflow only ever removed `pr-<N>-preview-…`, which belonged to that PR.

**Fix:** in CI, refuse to destroy when the environment's `dlpnext:branch` tag isn't exactly `HEAD_REF`. Also skip the destroy when another open PR has the same head ref (`gh pr list --head`).

### 4. The untagged rule may expire child manifests (important, check)

`infra/lib/stacks/shared-stack.ts:34`. `image.ts` accepts a tag that points to an image index, which the containerd image store pushes. In that case the `linux/amd64` manifest is stored untagged. ECR lifecycle rules have treated a manifest referenced only by an index as untagged. If that is still true, the day-old rule deletes the manifest that Beanstalk pulls, and the tag stops working after 24 hours.

**Fix:** check current ECR behaviour for manifests referenced by an index. If it is still true, either make sure the push writes a single manifest under the tag (refuse an index in `planImage`), or narrow the untagged rule.

### 5. A reopened PR isn't redeployed, and a closed PR can be deployed (pre-existing)

`.github/workflows/pr-preview-deploy.yaml:6`. The triggers are only `synchronize` and `labeled`. After a close (cleanup destroys the frontend) and a reopen, nothing is deployed until the next push. Adding `Deploy preview` to a closed PR deploys a frontend that the closed-PR cleanup never removes. Both gaps were in the old workflow too. Now that close destroys the branch frontend, they matter more.

**Fix:** add `reopened` to the triggers and `github.event.pull_request.state == 'open'` to the job `if`.

### 6. `docker build` flags need buildx (nit)

`infra/lib/frontend/image.ts:275`. `--provenance=false` and `--sbom=false` are buildx flags. Two setups fail after the deploy has started, with only `docker build`'s stderr as the error ("unknown flag: --provenance"): a Linux Docker Engine without the buildx plugin, and a run with `DOCKER_BUILDKIT=0`.

**Fix:** have `checkDocker` also run `docker buildx version` and give a clear install message.

### 7. The base image isn't pinned (nit)

`Dockerfile:1` and `Dockerfile:10`. The old file pinned `node:22.14-alpine`. `node:24-alpine` changes under every build, so two commits deployed a day apart can run different Node and Alpine versions. Each commit's tag is immutable, so a rebuild can't reproduce what is running.

**Fix:** pin a minor version (`node:24.x-alpine`) or a digest, and bump it on purpose.

## Checked and not flagged

- The old per-PR EB, Route 53 and S3 cleanup is gone. Previews left from the old workflow are covered by the manual retirement steps in `docs/deployment.md`.
- The instance role already has `AmazonEC2ContainerRegistryReadOnly` and `dlpnext/*` secret access, so it can pull images and read `dlpnext/app-settings`.
- Pages that read runtime settings are dynamic (`headers()`, `connection()`, or route params), so values from the image's build time aren't baked into them.
- On the Docker platform, `.platform/nginx/conf.d/elasticbeanstalk/https-redirect.conf` and the `/api/health` health check still apply.
- `HEAD_REF` is passed to the shell through `env:` and quoted, so there's no script injection. Fork PRs are excluded.
