# Deploying and destroying environments

How to create, update and destroy backends (the CDK app in `infra/`) and frontends (the `frontend:*` commands in `infra/`). The options themselves are described in `README.md`; this page is the set of commands.

## Terms

- **Backend**: one environment's three stacks. `DlpAccessNext-<env>-Data` holds the DynamoDB tables and the OpenSearch domain. `DlpAccessNext-<env>-Api` holds the AppSync API, the streaming Lambda and the environment's Beanstalk instance role. `DlpAccessNext-<env>-Auth` records which existing Cognito user pool and identity provider the environment uses.
- **Backend environment tiers**: `dev`, `pre-production` or `production`. These keep their tables when destroyed.
- **Backend feature environments**: `f-<slug>`, such as `f-search`. It uses dev's settings, but its tables are deleted with its stacks.
- **Shared stack**: `DlpAccessNext-Shared`, one per account. It holds the `dlpnext` ECR repository that every frontend's images are pushed to. It isn't part of any backend.
- **Frontend**: one git branch of the Next.js app running against one backend: an Elastic Beanstalk environment `dlpnext-<slug>` in the account's shared `dlpnext` application, running the commit's container image on the "Docker running on 64bit Amazon Linux 2023" platform, its own Cognito app client on the backend's user pool, the client's secret in Secrets Manager, and a DNS record. It isn't a CloudFormation stack; `frontend:deploy` and `frontend:destroy` create and remove those pieces. The slug is the branch name in lowercase, with every run of other characters replaced by `-` (`whunter/Multi_Env` becomes `whunter-multi-env`). The branch is served at `https://<slug>.dlp-access-dev.dlp.cloud.lib.vt.edu`.

## Before you start

Run every command from `infra/` with credentials for the target account. `production` lives in a separate account from the others. The commands need `node`, `git` (2.35 or later) and the AWS CLI; the EB CLI isn't used. `frontend:deploy` also needs Docker, installed and running, to build the app's image, and the account's [shared stack](#shared-stack-once-per-account) for the repository the image is pushed to. Creating a frontend also needs the account's [app-settings secret](#app-settings-secret-once-per-account). The `frontend:*` commands need the permissions listed under [Permissions for `frontend:*`](#permissions-for-frontend), whether you run them yourself or CI does.

Placeholders used below:

| Placeholder      | Meaning                                                                                                                |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `<env>`          | `dev`, `pre-production`, `production`, or `f-<slug>` (lowercase, at most 20 characters)                                |
| `<user pool ID>` | The environment's existing Cognito user pool, in the environment's region (`us-east-1`), such as `us-east-1_AbCd12345` |
| `<branch>`       | A git branch name, or its slug. Usually `$(git branch --show-current)`                                                 |
| `<account>`      | The account ID, `$ACCOUNT` below                                                                                       |
| `<N>`            | A pull request number                                                                                                  |

Notes that apply to every command:

- **Deploy backends with `npm run deploy`, not `npx cdk deploy`.** The script checks the options, prints the stacks it will deploy, and runs `cdk deploy --all` only if you type `y` or `yes`. It needs a terminal: without one, and without `--yes`, it exits 1 without deploying. `npx cdk deploy` works but skips the confirmation.
- **Read the stack check before confirming.** Creating and redeploying use the same command: a stack that exists is updated, with no error. So before the prompt, the script looks up what is deployed (with the `aws` CLI and your credentials) and lists each stack as `create`, `update` or `busy`. It then warns in red about anything you may not have meant:
  - the environment's user pool is repointed, or sign-in changes identity provider (often a forgotten `-c identity-provider`)
  - the search domain is resized (often a forgotten `-c production=true`)
  - tables or a search domain left over from a destroyed backend will make creating its Data stack fail
  - a stack is mid-operation, or the credentials are for a different account

  With warnings, the prompt asks "Deploy anyway?". The check never blocks a deploy: a lookup that fails, for example for lack of permissions, is listed as a warning and the deploy can go ahead. `--no-check` skips the check.

- **In CI, add `--yes`** to deploy without the prompt. See [Running in CI](#running-in-ci).
- **CDK never creates, changes or deletes a user pool.** The pool needs its own managed login domain and an `admin` group, set up outside CDK. `-c user-pool-id` only records which pool to use.
- **Pass `-c identity-provider=VT-SSO-OIDC` on every backend deploy** if users sign in through VT SSO. If you leave it out, the environment falls back to the pool's own accounts (`COGNITO`).
- **`-c production=true` picks the large search sizing:** three `m7g.medium.search` nodes. It is independent of `backend-env`. Pass it on every `production` deploy, or the next deploy shrinks the domain to the small sizing (one `t3.small.search` node). A frontend's instance size is `frontend:deploy --production` instead. When `backend-env` is `production`, the deploy script prints a red warning, and adds a line if this flag is missing.
- **Deploy and destroy frontends with `npm run frontend:deploy` and `npm run frontend:destroy`.** Both print a plan and ask before changing anything, with a red warning for the `production` backend.
- **Destroying a backend uses `npx cdk destroy`**, which asks for its own confirmation. There is no backend destroy script and no production warning, so check the account before destroying.

---

## First get the logged in account number

```bash
cd infra
ACCOUNT=$(aws sts get-caller-identity --query Account --output text)
```

## Shared stack (once per account)

Each account has one `DlpAccessNext-Shared` stack, deployed before the account's first frontend. It holds the `dlpnext` ECR repository (named after the Beanstalk application) that frontends push their images to:

- **Immutable tags, scan on push.** An image is tagged with its commit, so a tag never moves.
- **Untagged images expire after 1 day.** Only the newest 200 tagged images are kept, the same number of versions the Beanstalk application keeps.
- **The repository is retained** if the stack is deleted, with its images.

Deploy or update it with:

```bash
npm run deploy -- -c shared=true -c aws-account-id=$ACCOUNT
```

Notes:

- It needs only the account: no `backend-env` or `user-pool-id`. Passing a backend option with `-c shared=true` is refused, so one command never deploys both.
- The same stack check and prompt apply: the stack is listed as `create`, `update` or `busy`, with a warning if the credentials are for another account. There's no production warning, as the stack belongs to the account, not an environment; check the account before confirming in the production account.
- Backend deploys and `cdk destroy --all` for a backend never include it, so destroying a backend can't delete the account's images.
- To remove it, which you shouldn't need to, delete the stack with CloudFormation. The repository and its images stay; delete the repository separately with `aws ecr delete-repository --region us-east-1 --repository-name dlpnext --force` only if no frontend uses it.

  ```bash
  aws cloudformation delete-stack --region us-east-1 --stack-name DlpAccessNext-Shared
  ```

## App settings secret (once per account)

Every frontend reads its backend's AppSync API at `APPSYNC_API_URL`, which `frontend:deploy` sets from `--backend-env`, signing requests with the instance role. It reads the APIs outside the backend, for rights statements and feedback, with settings from one JSON secret per account, `dlpnext/app-settings`, in `us-east-1`. It is made by hand, outside CDK, like the user pool. `npm run dev:aws` reads the same secret. It holds three keys, each the name of the environment variable the app reads (see the README):

```json
{
  "RIGHTS_APPSYNC_GRAPHQL_ENDPOINT": "https://….appsync-api.us-east-1.amazonaws.com/graphql",
  "RIGHTS_APPSYNC_API_KEY": "…",
  "FEEDBACK_API_ENDPOINT": "https://…"
}
```

Create it in a new account from a file holding that JSON, so the API keys stay off the command line and out of your shell history:

```bash
aws secretsmanager create-secret --region us-east-1 --name dlpnext/app-settings \
  --description "App settings for every dlpnext frontend" \
  --secret-string file://app-settings.json
rm app-settings.json
```

Notes:

- **A new frontend gets each key as an environment secret** (`aws:elasticbeanstalk:application:environmentsecrets`), referenced as `<secret ARN>:<key>`. The values never appear in the environment's configuration, only the reference. Beanstalk reads them with the instance role, whose grant on `dlpnext/*` already covers the secret. Extracting a JSON key needs a platform version released on or after 13 January 2026; new frontends get the newest.
- **`frontend:deploy` refuses to create a frontend**, before changing anything, if the secret doesn't exist, isn't a JSON object, lacks any of the three keys, or has an empty or non-string value for one. The error names the secret or the missing keys, never a value.
- **Not yet confirmed on a real instance: that the Docker platform passes environment secrets into the app's container.** The AWS docs don't say. A frontend whose item pages show a rights statement has them, since the app reads these only from its environment. To check directly on the instance: `sudo docker exec $(sudo docker ps -q) printenv | cut -d= -f1` lists the variable names, without their values.
- **The references are set only when a frontend is created.** A redeploy doesn't read the secret or change them, like the other creation-time settings. Adding a key the app needs later means adding it to every existing frontend with `update-environment --option-settings` (below), or recreating them.
- **Beanstalk reads the values only when an instance starts.** After changing a value in the secret, refresh each frontend that should see it. Restarting the app server is enough and doesn't replace instances:

  ```bash
  aws secretsmanager put-secret-value --region us-east-1 --secret-id dlpnext/app-settings \
    --secret-string file://app-settings.json
  aws elasticbeanstalk restart-app-server --region us-east-1 --environment-name dlpnext-<slug>
  ```

  An `update-environment`, such as the next `frontend:deploy`, also refreshes them. Until then, instances keep the old values, and an instance added by scaling or replacement gets the new ones.

- **The secret no longer needs `AWS_APPSYNC_GRAPHQL_ENDPOINT` or `AWS_APPSYNC_API_KEY`** (the legacy AppSync API). Frontends created before ticket 12 have them as environment secrets; the app now ignores them and reads `APPSYNC_API_URL`, which they were also given at creation, so they read their backend after their next `frontend:deploy` without being recreated. No migration is needed. Once every frontend has been recreated, remove the two keys from the secret in each account by hand (`get-secret-value`, edit the JSON, `put-secret-value` as above): an environment still referencing a key the secret no longer has can fail to start an instance.
- **A frontend created before the references existed** has no rights statements or feedback form. Recreate it (`frontend:destroy`, then `frontend:deploy`; its Cognito client ID changes), or add the references to it, which keeps its client:

  ```bash
  ARN=$(aws secretsmanager describe-secret --region us-east-1 --secret-id dlpnext/app-settings --query ARN --output text)
  aws elasticbeanstalk update-environment --region us-east-1 --environment-name dlpnext-<slug> \
    --option-settings $(for key in RIGHTS_APPSYNC_GRAPHQL_ENDPOINT RIGHTS_APPSYNC_API_KEY FEEDBACK_API_ENDPOINT; do
      printf 'Namespace=aws:elasticbeanstalk:application:environmentsecrets,OptionName=%s,Value=%s:%s ' "$key" "$ARN" "$key"; done)
  ```

## Create

### New feature backend, no frontend

```bash
npm run deploy -- -c backend-env=f-<slug> -c aws-account-id=$ACCOUNT \
  -c user-pool-id=<user pool ID> -c identity-provider=VT-SSO-OIDC
```

### New tier backend, no frontend (`dev`, `pre-production`, `production`)

```bash
npm run deploy -- -c backend-env=<env> -c aws-account-id=$ACCOUNT \
  -c user-pool-id=<user pool ID> -c identity-provider=VT-SSO-OIDC
```

For production, run it in the production account and add `-c production=true`:

```bash
npm run deploy -- -c backend-env=production -c aws-account-id=$ACCOUNT -c production=true \
  -c user-pool-id=<user pool ID> -c identity-provider=VT-SSO-OIDC
```

Each backend has an SNS topic for OpenSearch streaming failure alerts (stack output `StreamingAlertTopicArn`). Nobody is subscribed by default; see [Alerting in the OpenSearch streaming runbook](opensearch-streaming.md#alerting) for how to subscribe, and for what to do when an alert arrives.

### New frontend attached to an existing backend

Check out the branch, then:

```bash
npm run frontend:deploy -- --backend-env <env>
```

Notes:

- The backend's Api and Auth stacks must already be deployed: the frontend reads the API URL, user pool and identity provider from the backend's SSM parameters.
- `--branch <name>` names the branch being deployed. It must match the checked-out branch, or HEAD must be detached (as in CI), since HEAD is what is deployed.
- **The deploy ships the commit at HEAD, not your working tree.** Commit what you want deployed first. Uncommitted and untracked changes are left out, and listed before the prompt.
- **Before the prompt, and before anything changes, it checks that Docker is running and that the account has the `dlpnext` repository** (from the [shared stack](#shared-stack-once-per-account)), and refuses, saying what to do, if not.
- **The app runs as a container image, `<account>.dkr.ecr.us-east-1.amazonaws.com/dlpnext:<full commit SHA>`.** The plan shows the image and whether it will be built or reused. It is built from `git archive` of the commit, extracted to a temporary directory (so the paths marked `export-ignore` in `.gitattributes` and anything uncommitted are left out), for `linux/amd64` whatever your machine is, without provenance or SBOM attestations (with them the image is an index whose manifests are each pushed under the immutable tag, and the app's own manifest is refused), then pushed. If the repository already has the commit's tag, the build is skipped; tags are immutable, so an image is never replaced. Before reusing the tag, or accepting it when the push is refused because another deploy pushed the same commit meanwhile, the deploy reads its manifest and refuses one that isn't an image with filesystem layers, such as a build attestation left by an earlier deploy, which Beanstalk can't pull. For an index, it checks the `linux/amd64` image. The refusal gives the `aws ecr batch-delete-image` command that deletes the tag, so the next deploy builds and pushes it again. On an Apple Silicon Mac the build runs under emulation and takes a few minutes.
- **The Beanstalk application version, `<slug>-<short SHA>`, holds only what runs the image:** a `Dockerrun.aws.json` naming it (container port 3000) and the commit's `.ebextensions/` (the settings every frontend shares, including the load balancer's health check on `/api/health`) and `.platform/nginx/` (the HTTP-to-HTTPS redirect).
- The certificate defaults to the stored wildcard certificate for `*.dlp-access-dev.dlp.cloud.lib.vt.edu`. Pass `--certificate <ACM certificate ARN>` only to use a different one, which must be in the same account and region.
- Add `--production` for a production-sized instance.
- `--rep-type <site>` picks the site the frontend serves, such as `iawa`; it defaults to `federated`. One image serves any site: the value becomes the environment's `REP_TYPE` variable and its `dlpnext:rep-type` tag, and the plan shows it before the prompt. It is lowercased, as the app reads it, and may only have letters, digits and `_ . -`, at most 64 characters.
- **Before creating the frontend, and before anything changes, it checks the account's [`dlpnext/app-settings` secret](#app-settings-secret-once-per-account)** has all three keys, and refuses, naming the secret or the missing keys, if not. The environment gets each key as an environment secret.
- The frontend creates its own Cognito app client on the environment's pool. The provider named by the backend's `identity-provider` must exist on the pool, or creating the client fails.
- A new environment is created on the newest version of the Docker on Amazon Linux 2023 platform branch.
- It waits for the new environment, then points the branch's domain name at it. `npm run frontend:status` prints the URL, sign-in settings and [what it is running](#see-what-a-frontend-is-running) afterwards.

### Update a frontend

Run the same command. When the branch's frontend exists, `frontend:deploy` only ships HEAD to it. It refuses if the frontend was created for another branch name with the same slug, or for another backend, or if its environment lacks the branch and backend tags (it was made some other way). It builds and pushes the commit's image unless the repository has it, then builds the commit's application version if the `dlpnext` application doesn't have it yet (a commit deployed before reuses its version), updates the environment to it, and waits for the update to finish. Settings made at creation (certificate, instance size, environment variables and the app-settings references) aren't changed; change them with `aws elasticbeanstalk update-environment --option-settings`, or destroy and redeploy the frontend.

The site, `REP_TYPE`, is a creation-time setting too, and the plan shows the one the frontend serves. Leave `--rep-type` out of a redeploy, or pass the same site; a different one is refused before the prompt. To change the site, destroy the frontend and deploy it again with the new `--rep-type`, so its `dlpnext:rep-type` tag stays true (setting `REP_TYPE` with `update-environment` would leave the tag behind). A frontend created before `--rep-type` has no tag and no `REP_TYPE`, so it serves `federated`.

#### A frontend still on the Node.js platform

Frontends created before the move to Docker run on the Node.js platform, and a redeploy refuses them: an environment can't change platform, and there is no automatic migration. `npm run frontend:status` warns about one. Destroy the frontend and deploy it again, from its branch:

```bash
npm run frontend:destroy -- --backend-env <env> --branch <branch>
npm run frontend:deploy -- --backend-env <env> --branch <branch>
```

The URL stays the same. The new frontend gets a new Cognito app client, so its client ID changes; update anything that uses the old one, such as a local `.env`. If the `dlpnext` application still has the Node.js version for the same commit (same label), the deploy deletes it and builds the Docker version in its place.

### See what a frontend is running

From `infra/`, for the checked-out branch's frontend (or pass `--branch <name>`, and `--profile <profile>` for other credentials):

```bash
npm run frontend:status
```

It only reads, and prints:

- the branch, the app URL, the Beanstalk endpoint, its state and health, and the application version;
- **the image** the version runs, `<account>.dkr.ecr.us-east-1.amazonaws.com/dlpnext:<full commit SHA>`, and **the commit**, read from the version's description. A version from the Node.js platform has no image. A version the application no longer lists, or one your credentials can't describe (`elasticbeanstalk:DescribeApplicationVersions`), shows as unknown, and the rest of the status still prints;
- **the platform**, such as `64bit Amazon Linux 2023 v4.14.5 running Docker`. A frontend still on the Node.js platform gets a warning, with the commands to [destroy and redeploy it](#a-frontend-still-on-the-nodejs-platform);
- **the site**, the environment's `REP_TYPE` variable as the app reads it. When `REP_TYPE` is unset, as on a frontend created before `--rep-type`, it shows `federated`, the app's default; when the `dlpnext:rep-type` tag says something else, it shows that too;
- the backend env, and what a local run needs to sign in with the frontend's Cognito client: issuer, client ID, identity provider, and the name of the secret holding the client secret (never its value).

A value an older frontend doesn't have shows as unknown, unset or `(no tag)`. A branch with no frontend, or one being destroyed, exits 1 and says so.

### New backend and new frontend together

Deploy the backend, then the frontend:

```bash
npm run deploy -- -c backend-env=<env> -c aws-account-id=$ACCOUNT \
  -c user-pool-id=<user pool ID> -c identity-provider=VT-SSO-OIDC
npm run frontend:deploy -- --backend-env <env>
```

For production, add `-c production=true` to the first and `--production` to the second.

---

## Destroy

### A specific frontend

```bash
npm run frontend:destroy -- --backend-env <env> --branch <branch>
```

Notes:

- `<env>` is the backend the frontend is attached to. The command refuses a frontend tagged for another backend, whose Cognito client would be left behind.
- `<branch>` can be the branch name or its slug, so you don't need the branch checked out.
- This terminates the Beanstalk environment, then deletes the DNS record, the Cognito app client and the client secret. Each step skips what is already gone, so re-run it if it stops partway. The backend and the user pool are not affected.

### All frontends attached to a backend

Each frontend's Beanstalk environment is tagged `dlpnext:backend-env=<env>`. To list the frontends attached to a backend:

```bash
aws resourcegroupstaggingapi get-resources --region us-east-1 \
  --resource-type-filters elasticbeanstalk:environment \
  --tag-filters Key=dlpnext:backend-env,Values=<env> \
  --query 'ResourceTagMappingList[].ResourceARN' --output text
```

Then destroy each one by its slug (the environment name without `dlpnext-`):

```bash
for arn in $(aws resourcegroupstaggingapi get-resources --region us-east-1 \
    --resource-type-filters elasticbeanstalk:environment \
    --tag-filters Key=dlpnext:backend-env,Values=<env> \
    --query 'ResourceTagMappingList[].ResourceARN' --output text); do
  npm run frontend:destroy -- --backend-env <env> --branch "${arn##*/dlpnext-}"
done
```

Notes:

- `frontend:destroy` asks before each frontend. Run in CI with `--yes` to skip the prompts, after checking the list.
- PR previews are ordinary frontends (see [PR previews](#pr-previews)), so they are found this way too.
- Beanstalk environments made outside the `frontend:*` commands, such as the old PR-preview workflow's `pr-<N>-preview-dlp-access-next` environments, aren't tagged and aren't found this way. If they use this backend's instance profile, delete them separately.

### A leftover `DlpAccessNext-Web-<slug>` stack

Frontends used to be CDK Web stacks. The CDK app can no longer synthesize one, so `cdk destroy` can't remove a leftover. Delete it with CloudFormation; this removes its Beanstalk application and environment, Cognito client, secret and DNS record:

```bash
aws cloudformation delete-stack --region us-east-1 --stack-name DlpAccessNext-Web-<slug>
aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name DlpAccessNext-Web-<slug>
```

Then recreate it with `npm run frontend:deploy` if it's still wanted; its URL is unchanged. To find any left: `aws cloudformation list-stacks --region us-east-1 --query "StackSummaries[?starts_with(StackName,'DlpAccessNext-Web-') && StackStatus!='DELETE_COMPLETE'].StackName"`.

### A backend

**Destroy the backend's frontends first** (see above). Frontends find their backend by name, not through cross-stack references, so CloudFormation won't stop you from deleting a backend that frontends still use. Those frontends would lose their instance role, the API and the SSM parameters they read.

```bash
npx cdk destroy --all -c backend-env=<env> -c aws-account-id=$ACCOUNT -c user-pool-id=<user pool ID>
```

Notes:

- `-c user-pool-id` is needed only because the app checks it whenever the backend stacks are in the app. It must be a well-formed pool ID in the environment's region. **The pool is not deleted.** Destroying the Auth stack deletes only its two SSM parameters.
- The app contains only the three backend stacks, so `--all` destroys only them. The shared stack, and with it the account's images, is never part of a backend's app.
- **Tables:** tier tables (`dev`, `pre-production`, `production`) are kept, with deletion protection still on. Recreating the tier fails until you delete or import them. Feature environment tables are deleted.
- **OpenSearch:** the domain is deleted in every environment, along with its indexes.
- To skip CDK and the `-c user-pool-id` check, delete the stacks with CloudFormation instead, Api first because it uses the Data stack's resources:

  ```bash
  aws cloudformation delete-stack --region us-east-1 --stack-name DlpAccessNext-<env>-Api
  aws cloudformation wait stack-delete-complete --region us-east-1 --stack-name DlpAccessNext-<env>-Api
  aws cloudformation delete-stack --region us-east-1 --stack-name DlpAccessNext-<env>-Data
  aws cloudformation delete-stack --region us-east-1 --stack-name DlpAccessNext-<env>-Auth
  ```

---

## Running in CI

Every deploy command above, and `frontend:destroy`, works in CI with `--yes` added. Every `cdk destroy` command works with `--force` added.

```bash
npm run deploy -- --yes -c backend-env=<env> -c aws-account-id=$ACCOUNT …
npx cdk destroy --all --force -c backend-env=<env> -c aws-account-id=$ACCOUNT …
```

### What `--yes` does

- **It skips the script's confirmation.** The plan and the production warning (and, for `frontend:deploy`, the deployed commit and any uncommitted changes) are still printed to the job log, followed by `Confirmed by --yes (CI).`
- **For `npm run deploy`, it also answers CDK's approval prompt.** It adds `--require-approval never`, so CDK doesn't stop to approve IAM policy or security group changes. If you pass your own `--require-approval`, that one is used instead.
- **`npm run deploy`'s stack check still runs.** Its stack list and warnings go to the job log, but they don't stop the deploy. Add `--no-check` to skip the lookups, for example when the job's role can't describe the stacks, tables and search domain.
- **It's for the scripts only.** `-y` means the same thing. `npm run deploy` removes the flag before calling `cdk deploy`.
- **It only works in CI.** The `CI` environment variable must be `true` or `1`; GitHub Actions sets it. Otherwise the script stops with `--yes only applies in CI (CI=true); run without it to confirm the deploy`. On your own machine, answer the prompt.
- **Production isn't treated differently.** `--yes` skips the production prompt too. The approval for production belongs to the pipeline, such as required reviewers on a GitHub Environment named `production`.

### PR previews

A PR preview is the PR branch's own frontend on the `dev` backend, made and removed by the same commands you run locally. `.github/workflows/pr-preview-deploy.yaml` and `pr-preview-cleanup.yaml` run them from `infra/`, with the PR head commit checked out (a detached HEAD):

- **Adding the `Deploy preview` label, or pushing to a PR that has it,** runs `npm run frontend:deploy -- --yes --backend-env dev --branch <PR head ref>`. The first run creates the frontend; later runs redeploy it.
- **The sticky PR comment** gives the preview's URL, the branch slug's URL: `https://<slug>.dlp-access-dev.dlp.cloud.lib.vt.edu`, the same as a local deploy of that branch. `frontend:deploy` writes it to the step output `app-url` when `GITHUB_OUTPUT` is set.
- **Closing a labelled PR** (merged or not) runs `npm run frontend:destroy -- --yes --backend-env dev --branch <PR head ref>`.
- **Only branches of this repository** get previews, since a fork's branch could share a slug with one of ours.
- **One run at a time per branch.** The two workflows' jobs share a concurrency group, so a destroy waits for a running deploy, and a push during a deploy queues another deploy. The group is set on the job rather than the workflow, so a run whose job is skipped (a different label, a fork PR) can't replace a queued deploy.
- **The workflows use the `AWS_ROLE_ARN` secret,** a GitHub OIDC role in the `dev` account. It needs the [permissions for `frontend:*`](#permissions-for-frontend).

A branch that already has a frontend, deployed by hand, gets it redeployed by the preview, and closing the PR destroys it.

### Permissions for `frontend:*`

The CI role (`AWS_ROLE_ARN`) is made by hand, outside CDK, and so is any policy you give people who run `frontend:*` themselves. `frontend:deploy`, `frontend:destroy` and `frontend:status` need the actions below. Every resource is in `us-east-1`.

| Service           | Actions                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Resource                                                                                                                                                          | Used for                                                                                                                                                                                 |
| ----------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ECR               | `ecr:GetAuthorizationToken`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `*`                                                                                                                                                               | `docker login`                                                                                                                                                                           |
| ECR               | `ecr:DescribeRepositories`, `ecr:BatchGetImage`, `ecr:BatchCheckLayerAvailability`, `ecr:InitiateLayerUpload`, `ecr:UploadLayerPart`, `ecr:CompleteLayerUpload`, `ecr:PutImage`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `arn:aws:ecr:us-east-1:<account>:repository/dlpnext`                                                                                                              | The preflight, checking whether the commit's tag exists, and pushing the image                                                                                                           |
| Elastic Beanstalk | `elasticbeanstalk:DescribeApplications`, `elasticbeanstalk:CreateApplication`, `elasticbeanstalk:UpdateApplicationResourceLifecycle`, `elasticbeanstalk:DescribeApplicationVersions`, `elasticbeanstalk:CreateApplicationVersion`, `elasticbeanstalk:DeleteApplicationVersion`, `elasticbeanstalk:CreateStorageLocation`, `elasticbeanstalk:ListAvailableSolutionStacks`, `elasticbeanstalk:DescribeEnvironments`, `elasticbeanstalk:DescribeEvents`, `elasticbeanstalk:DescribeConfigurationSettings`, `elasticbeanstalk:ListTagsForResource`, `elasticbeanstalk:AddTags`, `elasticbeanstalk:CreateEnvironment`, `elasticbeanstalk:UpdateEnvironment`, `elasticbeanstalk:TerminateEnvironment` | The `dlpnext` application, its versions and `dlpnext-*` environments, and the platforms (`ListAvailableSolutionStacks` and `CreateStorageLocation` take only `*`) | Creating the application, its versions and environments; redeploys; status; destroy                                                                                                      |
| S3                | `s3:PutObject`, `s3:GetObject`, `s3:DeleteObject`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               | The bucket `create-storage-location` returns, `arn:aws:s3:::elasticbeanstalk-us-east-1-<account>/*`                                                               | Uploading the source bundle to Beanstalk's storage bucket, Beanstalk reading it, and `delete-application-version --delete-source-bundle` when a Node.js-platform version is replaced     |
| Cognito           | `cognito-idp:ListUserPoolClients`, `cognito-idp:CreateUserPoolClient`, `cognito-idp:DescribeUserPoolClient`, `cognito-idp:DeleteUserPoolClient`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | The backends' user pools, `arn:aws:cognito-idp:us-east-1:<account>:userpool/<user pool ID>`                                                                       | The frontend's app client                                                                                                                                                                |
| Secrets Manager   | `secretsmanager:ListSecrets`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | `*`                                                                                                                                                               | Finding the frontend's client secret, including one scheduled for deletion                                                                                                               |
| Secrets Manager   | `secretsmanager:GetSecretValue`, `secretsmanager:CreateSecret`, `secretsmanager:PutSecretValue`, `secretsmanager:DeleteSecret`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `arn:aws:secretsmanager:us-east-1:<account>:secret:dlpnext/*`                                                                                                     | Checking the keys of `dlpnext/app-settings`; writing and deleting `dlpnext/<slug>/cognito-client-secret`                                                                                 |
| Route 53          | `route53:ListHostedZonesByName`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | `*`                                                                                                                                                               | Finding the `dlp.cloud.lib.vt.edu` zone                                                                                                                                                  |
| Route 53          | `route53:ListResourceRecordSets`, `route53:ChangeResourceRecordSets`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | That zone, `arn:aws:route53:::hostedzone/<zone ID>`                                                                                                               | The branch's DNS record                                                                                                                                                                  |
| SSM               | `ssm:GetParameter`, `ssm:GetParameters`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `arn:aws:ssm:us-east-1:<account>:parameter/dlp-access-next/*`                                                                                                     | Reading what each backend publishes: API URL, user pool, identity provider and Beanstalk service role                                                                                    |
| IAM               | `iam:PassRole`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `arn:aws:iam::<account>:role/dlp-access-next-*-eb` and `arn:aws:iam::<account>:role/dlp-access-next-*-eb-service`                                                 | Giving a new environment its backend's instance role (through the `dlp-access-next-<env>-eb` instance profile) and service role, and the application's lifecycle policy its service role |

Notes:

- **Beanstalk builds an environment with your credentials, not only its service role.** `CreateEnvironment`, `UpdateEnvironment` and `TerminateEnvironment` make and remove a CloudFormation stack (`awseb-e-…`) with the load balancer, Auto Scaling group, security groups, CloudWatch alarms and launch template. The caller needs those services' permissions too, and `CreateStorageLocation` creates the bucket the first time. The simplest way to give them is the AWS managed policy `AdministratorAccess-AWSElasticBeanstalk` alongside the list above. To scope the role down further, read the CloudTrail events of a deploy and a destroy for the role (event source other than `elasticbeanstalk.amazonaws.com`, with `userIdentity.arn` the role's session), and allow what they show.
- **`sts:GetCallerIdentity` needs no permission.** `frontend:deploy` uses it to learn the account.
- **`elasticbeanstalk:RestartAppServer`** is only for refreshing app settings by hand (see [App settings secret](#app-settings-secret-once-per-account)); the commands don't call it.
- **The production account's role** needs the same list, with that account's ID and user pool.
- **Checked on 2026-12-11** against the `dev` CI role, `GitHubActionsWorkflowRole-dlp-access-next`. Its CloudTrail events from PR #28's preview redeploy and destroy contain no call of the commands' own that the table lacks. The calls with `invokedBy` set to `elasticbeanstalk.amazonaws.com` or `cloudformation.amazonaws.com` are Beanstalk's, covered by the managed policy. Those runs didn't create a frontend, so every action in the table was also simulated against the role (below) and was allowed. Today the role gets the table's actions from its inline policy `dlpnext-frontend-cli` and from `AdministratorAccess-AWSElasticBeanstalk`.
- **One denial in CloudTrail is expected:** during `frontend:destroy`, Cognito's `DeleteUserPoolClient` calls `secretsmanager:DescribeSecret` on a `cognito-idp!…` secret of Cognito's own. It is denied and the delete still succeeds; don't grant it.

To check a role against the table, for example after changing its policies, simulate each action. `allowed` is what you want; anything else names a missing grant:

```bash
ROLE=arn:aws:iam::$ACCOUNT:role/GitHubActionsWorkflowRole-dlp-access-next
POOL=$(aws ssm get-parameter --region us-east-1 --name /dlp-access-next/dev/user-pool-id --query Parameter.Value --output text)
ZONE=$(aws route53 list-hosted-zones-by-name --dns-name dlp.cloud.lib.vt.edu \
  --query "HostedZones[?Name=='dlp.cloud.lib.vt.edu.' && Config.PrivateZone==\`false\`].Id" --output text)
EB=arn:aws:elasticbeanstalk:us-east-1:$ACCOUNT
SECRET=arn:aws:secretsmanager:us-east-1:$ACCOUNT:secret:dlpnext/check/cognito-client-secret-AbCdEf
while read -r action resource; do
  printf '%-52s %s\n' "$action" "$(aws iam simulate-principal-policy --policy-source-arn "$ROLE" \
    --action-names "$action" --resource-arns "$resource" \
    --context-entries ContextKeyName=iam:PassedToService,ContextKeyValues=elasticbeanstalk.amazonaws.com,ContextKeyType=string \
    --query 'EvaluationResults[0].EvalDecision' --output text)"
done <<EOF
ecr:GetAuthorizationToken *
ecr:DescribeRepositories arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
ecr:BatchGetImage arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
ecr:BatchCheckLayerAvailability arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
ecr:InitiateLayerUpload arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
ecr:UploadLayerPart arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
ecr:CompleteLayerUpload arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
ecr:PutImage arn:aws:ecr:us-east-1:$ACCOUNT:repository/dlpnext
elasticbeanstalk:DescribeApplications $EB:application/dlpnext
elasticbeanstalk:CreateApplication $EB:application/dlpnext
elasticbeanstalk:UpdateApplicationResourceLifecycle $EB:application/dlpnext
elasticbeanstalk:DescribeApplicationVersions $EB:applicationversion/dlpnext/check-0000000
elasticbeanstalk:CreateApplicationVersion $EB:applicationversion/dlpnext/check-0000000
elasticbeanstalk:DeleteApplicationVersion $EB:applicationversion/dlpnext/check-0000000
elasticbeanstalk:CreateStorageLocation *
elasticbeanstalk:ListAvailableSolutionStacks *
elasticbeanstalk:DescribeEnvironments $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:DescribeEvents $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:DescribeConfigurationSettings $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:ListTagsForResource $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:AddTags $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:CreateEnvironment $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:UpdateEnvironment $EB:environment/dlpnext/dlpnext-check
elasticbeanstalk:TerminateEnvironment $EB:environment/dlpnext/dlpnext-check
s3:PutObject arn:aws:s3:::elasticbeanstalk-us-east-1-$ACCOUNT/dlpnext/check.zip
s3:GetObject arn:aws:s3:::elasticbeanstalk-us-east-1-$ACCOUNT/dlpnext/check.zip
s3:DeleteObject arn:aws:s3:::elasticbeanstalk-us-east-1-$ACCOUNT/dlpnext/check.zip
cognito-idp:ListUserPoolClients arn:aws:cognito-idp:us-east-1:$ACCOUNT:userpool/$POOL
cognito-idp:CreateUserPoolClient arn:aws:cognito-idp:us-east-1:$ACCOUNT:userpool/$POOL
cognito-idp:DescribeUserPoolClient arn:aws:cognito-idp:us-east-1:$ACCOUNT:userpool/$POOL
cognito-idp:DeleteUserPoolClient arn:aws:cognito-idp:us-east-1:$ACCOUNT:userpool/$POOL
secretsmanager:ListSecrets *
secretsmanager:GetSecretValue arn:aws:secretsmanager:us-east-1:$ACCOUNT:secret:dlpnext/app-settings-AbCdEf
secretsmanager:CreateSecret $SECRET
secretsmanager:PutSecretValue $SECRET
secretsmanager:DeleteSecret $SECRET
route53:ListHostedZonesByName *
route53:ListResourceRecordSets arn:aws:route53:::hostedzone/${ZONE#/hostedzone/}
route53:ChangeResourceRecordSets arn:aws:route53:::hostedzone/${ZONE#/hostedzone/}
ssm:GetParameter arn:aws:ssm:us-east-1:$ACCOUNT:parameter/dlp-access-next/dev/user-pool-id
ssm:GetParameters arn:aws:ssm:us-east-1:$ACCOUNT:parameter/dlp-access-next/dev/user-pool-id
iam:PassRole arn:aws:iam::$ACCOUNT:role/dlp-access-next-dev-eb
iam:PassRole arn:aws:iam::$ACCOUNT:role/dlp-access-next-dev-eb-service
EOF
```

For another backend, replace `dev` in the SSM and role names. Simulation needs `iam:SimulatePrincipalPolicy`.

---

## Retiring the old PR preview deployment

Before ticket 09, PR previews ran on a separate setup. Once this branch is merged to `main`, nothing creates these resources any more, and they can be deleted by hand in the `dev` account. Until then, `main`'s old workflows still use them: don't delete anything before the merge.

For each item, first **find** it, then **confirm nothing still references it**, then **delete** it. Work in this order: the DNS records go before the environments, because a CNAME left pointing at a freed `…elasticbeanstalk.com` name can be taken over by anyone who creates an environment with that name.

Route 53 is global, so its commands take no region. The zone is the public `dlp.cloud.lib.vt.edu` zone, the one `frontend:deploy` uses:

```bash
ZONE=$(aws route53 list-hosted-zones-by-name --dns-name dlp.cloud.lib.vt.edu \
  --query "HostedZones[?Name=='dlp.cloud.lib.vt.edu.' && Config.PrivateZone==\`false\`].Id" --output text)
echo "$ZONE"
```

`echo` should print one `/hostedzone/…` ID. If it prints nothing, or more than one, stop: the zone isn't what this checklist expects.

### 1. The old preview DNS records

The old workflow made a CNAME `pr-<N>-preview-dlp-access-next.dlp-access-dev.<zone name>` per PR, pointing at its environment, and removed it only when the PR closed cleanly. It took the zone from the `ROUTE53_HOSTED_ZONE_ID` and `ROUTE53_HOSTED_ZONE_NAME` GitHub secrets, which can't be read back; they are expected to name `dlp.cloud.lib.vt.edu`, the zone the current frontends use. If step 2 finds `pr-*` environments but no records are found here, ask whoever set those secrets which zone they named before going on.

Find them:

```bash
aws route53 list-resource-record-sets --hosted-zone-id "$ZONE" \
  --query "ResourceRecordSets[?Type=='CNAME' && starts_with(Name, 'pr-') && contains(Name, '-preview-dlp-access-next.')].[Name,ResourceRecords[0].Value]" \
  --output table
```

Confirm: each value should be a `pr-…-preview-dlp-access-next…elasticbeanstalk.com` name. A record pointing anywhere else isn't one of these; leave it.

Delete one (repeat per record), passing the record set exactly as Route 53 returns it:

```bash
NAME=pr-<N>-preview-dlp-access-next.dlp-access-dev.dlp.cloud.lib.vt.edu.
RECORD=$(aws route53 list-resource-record-sets --hosted-zone-id "$ZONE" \
  --query "ResourceRecordSets[?Name=='$NAME' && Type=='CNAME'] | [0]" --output json)
aws route53 change-resource-record-sets --hosted-zone-id "$ZONE" \
  --change-batch "{\"Changes\":[{\"Action\":\"DELETE\",\"ResourceRecordSet\":$RECORD}]}"
```

### 2. The `pr-*` environments

Find them:

```bash
aws elasticbeanstalk describe-environments --region us-east-1 --application-name dlp-access-next --no-include-deleted \
  --query 'Environments[].[EnvironmentName,Status,CNAME]' --output table
```

This lists every environment in the old application, not only previews. Only the `pr-<N>-preview-dlp-access-next` ones are retired here. Any other environment there isn't one the old workflows made: find out who uses it before going on. If it stays, so do the template, the application and possibly the repository: skip steps 3, 4 and 6, and do the rest.

Confirm, for each `pr-*` environment: no DNS record still points at it (step 1), and nobody is using it: the PR it was for is closed (`gh pr view <N> --json state`).

Delete each and wait. The waiter gives up after about 7 minutes and exits non-zero even if the termination is going fine; if it does, run it again:

```bash
aws elasticbeanstalk terminate-environment --region us-east-1 --environment-name pr-<N>-preview-dlp-access-next
aws elasticbeanstalk wait environment-terminated --region us-east-1 --application-name dlp-access-next \
  --environment-names pr-<N>-preview-dlp-access-next
```

### 3. The `dev-env-sc` configuration template

Find it:

```bash
aws elasticbeanstalk describe-applications --region us-east-1 --application-names dlp-access-next \
  --query 'Applications[0].ConfigurationTemplates'
```

Confirm: nothing in the repository names it (`git grep dev-env-sc origin/main -- .github infra src scripts` finds nothing after the merge; the docs mention it on purpose). If you want to keep its settings, save them first with `aws elasticbeanstalk describe-configuration-settings --region us-east-1 --application-name dlp-access-next --template-name dev-env-sc > dev-env-sc.json`.

Delete it:

```bash
aws elasticbeanstalk delete-configuration-template --region us-east-1 --application-name dlp-access-next --template-name dev-env-sc
```

### 4. The `dlp-access-next` Beanstalk application

Find it, and anything still in it:

```bash
aws elasticbeanstalk describe-applications --region us-east-1 --application-names dlp-access-next
aws elasticbeanstalk describe-environments --region us-east-1 --application-name dlp-access-next --no-include-deleted \
  --query 'Environments[].EnvironmentName'
```

Confirm: the second command prints `[]` (steps 2 and 3 are done). This is the old `dlp-access-next` application, not `dlpnext`, the application every current frontend is in.

Before deleting it, note the bucket its versions' source bundles are in, for step 5 (a GitHub secret's value can't be read back):

```bash
aws elasticbeanstalk describe-application-versions --region us-east-1 --application-name dlp-access-next \
  --query 'ApplicationVersions[].SourceBundle.S3Bucket' --output text | tr '\t' '\n' | sort -u
```

Delete it. Its application versions go with it; their source bundles stay in S3 (step 5):

```bash
aws elasticbeanstalk delete-application --region us-east-1 --application-name dlp-access-next
```

### 5. The old source bundles

The old workflow uploaded `app-<commit>.zip` bundles under `dlp-access-next/` in the bucket named by the `EB_S3_BUCKET` GitHub secret, the one noted in step 4.

Find them:

```bash
aws s3 ls --region us-east-1 s3://<EB_S3_BUCKET>/dlp-access-next/
```

Confirm: the application is gone (step 4), so no version refers to them, and the prefix holds only `app-*.zip` files.

Delete them:

```bash
aws s3 rm --region us-east-1 s3://<EB_S3_BUCKET>/dlp-access-next/ --recursive
```

If the bucket is Beanstalk's own (`elasticbeanstalk-us-east-1-<account>`), leave the bucket: current frontends store their bundles there too.

### 6. The `dlp-access-next/dev` ECR repository

Find it and its images:

```bash
aws ecr describe-repositories --region us-east-1 --repository-names dlp-access-next/dev
aws ecr list-images --region us-east-1 --repository-name dlp-access-next/dev --query 'length(imageIds)'
```

Confirm: no environment runs one of its images. Every current frontend runs from `dlpnext`, and the `pr-*` environments are gone (step 2). To check the running frontends:

```bash
aws elasticbeanstalk describe-environments --region us-east-1 --no-include-deleted --query 'Environments[].[ApplicationName,EnvironmentName]' --output text
```

Only `dlpnext` environments should be listed. The repository being deleted is `dlp-access-next/dev`, not `dlpnext`, the repository every current frontend uses.

Delete it with its images:

```bash
aws ecr delete-repository --region us-east-1 --repository-name dlp-access-next/dev --force
```

### 7. The `ci/dlp-access-next/deploy-app-secrets` secret

Its job passed to `dlpnext/app-settings` (ticket 02).

Find it, with when it was last read:

```bash
aws secretsmanager describe-secret --region us-east-1 --secret-id ci/dlp-access-next/deploy-app-secrets \
  --query '[Name,LastAccessedDate]'
```

Confirm: nothing in the repository names it (`git grep deploy-app-secrets origin/main -- .github infra src scripts` finds nothing after the merge; the docs mention it on purpose), and `LastAccessedDate` is no later than the merge. Secrets Manager records the date only, not the time, so check a day after the merge. If it's later, something else still reads it: find that before deleting.

Delete it. It can be restored for 30 days:

```bash
aws secretsmanager delete-secret --region us-east-1 --secret-id ci/dlp-access-next/deploy-app-secrets --recovery-window-in-days 30
```

### 8. The old workflows' GitHub secrets

The old workflows also read `AWS_ACCOUNT_ID`, `EB_S3_BUCKET`, `ROUTE53_HOSTED_ZONE_ID` and `ROUTE53_HOSTED_ZONE_NAME`. The current ones read only `AWS_ROLE_ARN`.

Find them:

```bash
gh secret list
```

Confirm: no workflow on any active branch reads them:

```bash
git fetch --prune origin
for ref in $(git for-each-ref --format='%(refname)' refs/remotes/origin); do
  git grep -l -E 'secrets\.(AWS_ACCOUNT_ID|EB_S3_BUCKET|ROUTE53_HOSTED_ZONE_ID|ROUTE53_HOSTED_ZONE_NAME)' "$ref" -- .github
done
```

Delete each secret no branch reads:

```bash
gh secret delete EB_S3_BUCKET
```

### 9. The old policies on the CI role

The CI role, `GitHubActionsWorkflowRole-dlp-access-next`, still has two policies from the old workflows. The current commands get what they need from the inline policy `dlpnext-frontend-cli` and `AdministratorAccess-AWSElasticBeanstalk`:

- `GHActionsElasticBeanstalkCorePermissions-dlp-access-next`, a customer-managed policy: ECR push to `dlp-access-next/*`, Beanstalk actions on the `dlp-access-next` application, `iam:PassRole` on the default `AWSElasticBeanstalkServiceRole` and `aws-elasticbeanstalk-ec2-role`, and changes to the `dlp.cloud.lib.vt.edu` zone's records.
- `ReadDlpAccessNextPreviewSecrets`, an inline policy, for the old workflow's secret.

Find them. Reading the inline policy needs `iam:GetRolePolicy`:

```bash
R=GitHubActionsWorkflowRole-dlp-access-next
OLD=arn:aws:iam::$ACCOUNT:policy/GHActionsElasticBeanstalkCorePermissions-dlp-access-next
aws iam list-attached-role-policies --role-name $R
aws iam list-role-policies --role-name $R
aws iam get-role-policy --role-name $R --policy-name ReadDlpAccessNextPreviewSecrets
```

Confirm that the role still works without them. Do this after steps 1 to 8, so nothing the old workflows made is left to need them:

1. Save the inline policy, so it can be put back:

   ```bash
   aws iam get-role-policy --role-name $R --policy-name ReadDlpAccessNextPreviewSecrets \
     --query PolicyDocument --output json > ReadDlpAccessNextPreviewSecrets.json
   ```

2. Remove both from the role:

   ```bash
   aws iam detach-role-policy --role-name $R --policy-arn $OLD
   aws iam delete-role-policy --role-name $R --policy-name ReadDlpAccessNextPreviewSecrets
   ```

3. Run the simulation under [Permissions for `frontend:*`](#permissions-for-frontend). Every line must say `allowed`. If any doesn't, the new setup still relies on an old grant. Put both back, then add that action to `dlpnext-frontend-cli` before trying again:

   ```bash
   aws iam attach-role-policy --role-name $R --policy-arn $OLD
   aws iam put-role-policy --role-name $R --policy-name ReadDlpAccessNextPreviewSecrets \
     --policy-document file://ReadDlpAccessNextPreviewSecrets.json
   ```

4. With everything `allowed`, add the `Deploy preview` label to a test PR, push to it, then close it. Both workflows should succeed. This also covers the calls that simulation can't, such as Beanstalk's own calls made with the role.

Delete the managed policy itself only if no other role, user or group uses it. Its non-default versions go first:

```bash
aws iam list-entities-for-policy --policy-arn $OLD
for v in $(aws iam list-policy-versions --policy-arn $OLD --query 'Versions[?IsDefaultVersion==`false`].VersionId' --output text); do
  aws iam delete-policy-version --policy-arn $OLD --version-id $v
done
aws iam delete-policy --policy-arn $OLD
rm ReadDlpAccessNextPreviewSecrets.json
```
