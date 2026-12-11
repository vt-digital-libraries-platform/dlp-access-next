## Title of Pull Request(PR) [REQUIRED]

Revert to docker deployment/hosting model. Update Github workflows for pr-previews to reflect CI changes.

## 🔗 Asana, 4Help, and Related Links [REQUIRED]

**Asana Ticket**: [Insert link]  
**4Help Ticket (if applicable)**: N/A  
**Other References**: `docs/tickets/01`–`12` (the work broken into tickets), `docs/deployment.md` (updated deploy guide), `docs/pr-review-docker-deploy.md` (self-review of this branch), PR #28 (test PR used to verify the preview workflows)

## ✨ What Does This Pull Request Do? [REQUIRED]

Moves frontends back to the Elastic Beanstalk **Docker** platform: one container image per commit, kept in a shared ECR repository. The app now reads its settings when it runs, not when it's built, so one image can serve any backend and any site. The PR-preview workflows no longer run their own EB, ECR and Route 53 shell steps. They now call the same `frontend:deploy` / `frontend:destroy` commands used locally.

## 🛠️ Summary of Changes [REQUIRED]

- **Container deploys:** `frontend:deploy` builds a `linux/amd64` image from `git archive` of HEAD and pushes it to ECR as `dlpnext:<sha>` (skipped if that tag already exists). It then ships a small `Dockerrun.aws.json` bundle with the aws CLI. The EB CLI is no longer needed.
- **New `DlpAccessNext-Shared` stack** (`-c shared=true`, once per account): the `dlpnext` ECR repository, with immutable tags and lifecycle rules.
- **Runtime settings:** `APPSYNC_API_URL`, `REP_TYPE` and the `dlpnext/app-settings` secret (passed in as Beanstalk environment secrets) replace the `NEXT_PUBLIC_*` build args. The Feedback page now reads its endpoint on the server.
- **`--rep-type <site>`** on `frontend:deploy` (e.g. `iawa`). `frontend:status` now shows the commit, image and site a frontend is running.
- **Data pages read the deploy's own backend API** through IAM-signed GraphQL requests (`graphqlRequest.ts`), not the legacy API. Removed `src/lib/appsync.ts`. Collection map built from `heirarchy_path`.
- **Dockerfile:** hardened, and `/api/health` added for the load balancer health check.
- **PR preview workflows:** rewritten to call `frontend:deploy` / `frontend:destroy` against `dev`. Concurrency is set per job, keyed on repo and branch.
- **CI role:** IAM permissions for `frontend:*`, checked with IAM simulation and CloudTrail. The old policies are removed.
- **Docs:** `docs/deployment.md` is expanded and replaces the root `DEPLOYMENT.md`. It includes a checklist for removing the old PR-preview resources.
- **Tests:** added `vitest` plus `test` / `typecheck` npm scripts, with new tests for the fetch utils and infra.

## 🧪 How Should PR Be Tested? [REQUIRED]

_Step 1:_ `npm ci && npm test && npm run typecheck`, and `cd infra && npm test`.  
_Step 2:_ With Docker running and `dev` credentials, check out this branch and run `npm run frontend:deploy -- --backend-env dev` from `infra/`. Then run `npm run frontend:status`.  
_Step 3:_ Open the printed URL. Check that home, collection, item and search pages load `dev` data, and that the Feedback form submits.  
_Step 4:_ Add the `Deploy preview` label to a test PR and check that the sticky comment links to a working preview. Close the PR and check that the frontend and its DNS record are removed.  
_Expected behavior:_ The frontend runs as a container (Ready/Green), HTTP redirects to HTTPS, and pages show data from the frontend's own backend.

## ♿ Accessibility Testing [REQUIRED]

- [x] Does this PR change anything in the front-end? This includes backend-only changes that may affect front end components (data schema changes, global configs, package version updates, etc.)

Data fetching and the Feedback form's endpoint changed. Markup and styling did not.

OS/Browser/Screen reader details: _[fill in]_

- [ ] Complete an axe DevTools full or partial page scans and link it here ([axe DevTools scanning docs](https://docs.deque.com/devtools-for-web/4/en/devtools-scanning))
- [ ] Keyboard navigability: Focus ring showing on all focusable/interactive elements in expected order, standard interaction present ([keyboard testing basics](https://knowbility.org/blog/2018/keyboard-testing-basics/))
- [ ] Screen reader comprehension: No elements hidden from screen reader, alt text, no repeated text ([screen reader keyboard shortcuts](https://dequeuniversity.com/screenreaders/))
- [ ] Color contrast at least WCAG AA ([contrast checker](https://webaim.org/resources/contrastchecker/))
- [ ] Accessible markup used (e.g., proper heading levels, labels, roles, and semantic HTML as much as possible)
- [ ] Other accessibility testing (please describe):

## 📝 Additional Notes

- **Test from:** `whunter/feature/docker-deploy`.
- **New dependency:** `vitest` (dev only).
- **Do this once per account before the first deploy:** deploy the shared stack and create the `dlpnext/app-settings` secret. See `docs/deployment.md`.
- **Existing frontends:** frontends still on the Node.js platform must be destroyed and redeployed. See "A frontend still on the Node.js platform".
- **After merge:** remove the old preview resources by hand, following "Retiring the old PR preview deployment" in `docs/deployment.md`. Don't do this before the merge, because `main`'s workflows still use them.
- **Effect on existing frontends:** closing a labelled PR now destroys the branch's frontend, including one deployed by hand.
- **Open review items** (`docs/pr-review-docker-deploy.md`): the ECR lifecycle could expire an image that a long-running frontend still uses, and the base image isn't pinned.

## 👥 Interested Parties

Tag any reviewers or stakeholders you'd like to include in the discussion:  
@username

---

🚨[REQUIRED] - Required fields/information in the pull request
