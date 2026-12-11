# 10: CI role permissions and retirement checklist

**What to build:** Someone setting up or auditing CI, or retiring the old deployment, can do it from `docs/deployment.md` alone.

1. **CI role permissions.** The GitHub OIDC role (`AWS_ROLE_ARN`) stays hand-made. The docs list what it needs for `frontend:*`: ECR push to `dlpnext`, Beanstalk application/version/environment operations, the Beanstalk storage bucket, Cognito user-pool clients, Secrets Manager `dlpnext/*`, Route 53 record changes, SSM parameter reads, and `iam:PassRole` on the backend's instance and service roles.
2. **Retirement checklist, done by hand after cutover:** the old `dlp-access-next` EB application and its `pr-*` environments, the `dev-env-sc` configuration template, the `dlp-access-next/dev` ECR repository, the `ci/dlp-access-next/deploy-app-secrets` secret, and any Route 53 records the old preview workflow created.

**Blocked by:** 09

**Status:** done

- [x] The permissions list is checked against a real CI run of 09 (deploy and destroy)
- [x] Each checklist item has the command to find it and the command to delete it
- [x] The checklist says to confirm nothing still references an item before deleting it

## Evidence from ticket 09 (2026-12-11)

PR #28 ran both preview workflows with the current hand-made CI role. `frontend:deploy` succeeded: the preview served dev data. `frontend:destroy` on close removed both the DNS record and the `dlpnext-whunter-feature-docker-deploy` environment. So the role as it is today already has what `frontend:*` needs. The CloudTrail events of those two runs (or the role's attached policies) are the place to check the documented list against.

## Implementation (2026-12-11)

- **Permissions:** `docs/deployment.md` has "Permissions for `frontend:*`", a table of every action the `frontend:*` commands call, with its resource and what it's for, taken from the `aws` calls in `infra/lib/frontend/`. "Before you start" and "PR previews" link to it instead of listing actions. The table names permissions the ticket left out: `AddTags` (the environment's tags on create), `s3:GetObject`/`DeleteObject` on the storage bucket, `ListSecrets` and `ListHostedZonesByName` (which take only `*`). The notes say Beanstalk builds the environment's CloudFormation stack with the caller's credentials, and suggest the managed policy `AdministratorAccess-AWSElasticBeanstalk` for that part.
- **Retirement:** "Retiring the old PR preview deployment" has nine steps, each with find, confirm and delete commands: DNS records first (a dangling CNAME to a freed Beanstalk name can be taken over), then the `pr-*` environments, `dev-env-sc`, the `dlp-access-next` application, its source bundles in the `EB_S3_BUCKET` bucket, the `dlp-access-next/dev` repository, the `ci/dlp-access-next/deploy-app-secrets` secret, and the old workflows' GitHub secrets (`AWS_ACCOUNT_ID`, `EB_S3_BUCKET`, `ROUTE53_HOSTED_ZONE_ID`, `ROUTE53_HOSTED_ZONE_NAME`), and last, the CI role's two old policies. The bundles, the GitHub secrets, the old policies and the ordering go beyond the ticket's list. It says to wait for this branch to merge: `main` still runs the old workflows.

## Verification (2026-12-11)

Checked with the `vtdlp-whunter-workload` user in the `dev` account:

- **CloudTrail:** the CI role is `GitHubActionsWorkflowRole-dlp-access-next`. The PR #28 runs on 2026-12-11 were sessions `GHActions_dlp-access-next-48779139208` (the deploy, 12:06–12:16 UTC) and `-48781738926` (the destroy, 12:22–12:26). They were a redeploy and a destroy, not a first creation. Every call the commands made themselves is in the table. The other calls, with `invokedBy` `elasticbeanstalk`/`cloudformation` (Auto Scaling, CloudFormation, EC2, ELB, CloudWatch, S3 bucket reads), are Beanstalk's and come from `AdministratorAccess-AWSElasticBeanstalk`. CloudTrail management events don't show S3 object calls.
- **Two denials:**
  - The deploy's first attempt at 12:06 was denied `ecr:DescribeRepositories` on `dlpnext`. The re-run at 12:14 succeeded, so the role's policy was changed in between; that grant is now in the inline policy `dlpnext-frontend-cli`.
  - The destroy's `DeleteUserPoolClient` made Cognito call `secretsmanager:DescribeSecret` on its own `cognito-idp!…` secret, which was denied without failing the delete. The docs say not to grant it.
- **Creation-only actions** (`CreateEnvironment`, `AddTags`, `CreateUserPoolClient`, `CreateSecret`, `PassRole` …) weren't in those runs, so every action in the table was checked with `iam:SimulatePrincipalPolicy`: all 43 allowed. The simulation script is in the docs, for future audits.
- **Old policies:** the role still has `GHActionsElasticBeanstalkCorePermissions-dlp-access-next` (the old `dlp-access-next` application, `dlp-access-next/*` repositories and the default EB roles) and the inline `ReadDlpAccessNextPreviewSecrets`. `iam:GetRolePolicy` was denied to this user, so it couldn't be shown that the new grants don't rely on them. Retirement step 9 removes them, re-runs the simulation, and says how to put them back if any action is then denied.
- **Checklist commands:** the find commands of steps 1–4, 6 and 7 were run, and fixed where they failed:
  - The zone lookup's `!Config.PrivateZone` filter returned nothing; it's now ``Config.PrivateZone==`false` ``.
  - Step 1's `pr-` filter also matched a fixity-service record; it now also requires `-preview-dlp-access-next.`.
  - State today: no old `pr-*` environments or records; `dev-env-sc` still exists; the old bundles are in `elasticbeanstalk-us-east-1-226388486048`, Beanstalk's own bucket (step 5: keep the bucket).
  - `ci/dlp-access-next/deploy-app-secrets` was last read on 2026-12-11 UTC, by the old workflow's run at 12:01, so step 7's date check must come after the merge.
