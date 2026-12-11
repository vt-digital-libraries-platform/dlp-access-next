# 10: CI role permissions and retirement checklist

**What to build:** Someone setting up or auditing CI, or retiring the old deployment, can do it from `docs/deployment.md` alone.

1. **CI role permissions.** The GitHub OIDC role (`AWS_ROLE_ARN`) stays hand-made. The docs list what it needs for `frontend:*`: ECR push to `dlpnext`, Beanstalk application/version/environment operations, the Beanstalk storage bucket, Cognito user-pool clients, Secrets Manager `dlpnext/*`, Route 53 record changes, SSM parameter reads, and `iam:PassRole` on the backend's instance and service roles.
2. **Retirement checklist, done by hand after cutover:** the old `dlp-access-next` EB application and its `pr-*` environments, the `dev-env-sc` configuration template, the `dlp-access-next/dev` ECR repository, the `ci/dlp-access-next/deploy-app-secrets` secret, and any Route 53 records the old preview workflow created.

**Blocked by:** 09

**Status:** needs-human (docs written; the CloudTrail check is left)

- [ ] The permissions list is checked against a real CI run of 09 (deploy and destroy)
- [x] Each checklist item has the command to find it and the command to delete it
- [x] The checklist says to confirm nothing still references an item before deleting it

## Evidence from ticket 09 (2026-12-11)

PR #28 ran both preview workflows with the current hand-made CI role. `frontend:deploy` succeeded: the preview served dev data. `frontend:destroy` on close removed both the DNS record and the `dlpnext-whunter-feature-docker-deploy` environment. So the role as it is today already has what `frontend:*` needs. The CloudTrail events of those two runs (or the role's attached policies) are the place to check the documented list against.

## Implementation (2026-12-11)

- **Permissions:** `docs/deployment.md` has "Permissions for `frontend:*`", a table of every action the `frontend:*` commands call, with its resource and what it's for, taken from the `aws` calls in `infra/lib/frontend/`. "Before you start" and "PR previews" link to it instead of listing actions. The table names permissions the ticket left out: `AddTags` (the environment's tags on create), `s3:GetObject`/`DeleteObject` on the storage bucket, `ListSecrets` and `ListHostedZonesByName` (which take only `*`). The notes say Beanstalk builds the environment's CloudFormation stack with the caller's credentials, and suggest the managed policy `AdministratorAccess-AWSElasticBeanstalk` for that part.
- **Retirement:** "Retiring the old PR preview deployment" has eight steps, each with find, confirm and delete commands: DNS records first (a dangling CNAME to a freed Beanstalk name can be taken over), then the `pr-*` environments, `dev-env-sc`, the `dlp-access-next` application, its source bundles in the `EB_S3_BUCKET` bucket, the `dlp-access-next/dev` repository, the `ci/dlp-access-next/deploy-app-secrets` secret, and the old workflows' GitHub secrets (`AWS_ACCOUNT_ID`, `EB_S3_BUCKET`, `ROUTE53_HOSTED_ZONE_ID`, `ROUTE53_HOSTED_ZONE_NAME`). The bundles, the GitHub secrets and the ordering go beyond the ticket's list. It says to wait for this branch to merge: `main` still runs the old workflows.

Left for a human: the first box. No AWS credentials were available to the agent, so the list wasn't compared with CloudTrail. To check it, in the `dev` account, look up the CI role's CloudTrail events during PR #28's deploy and destroy runs. Compare each `eventSource`/`eventName` with the table, adding what's missing and marking anything unused. Then remove "Not yet checked against CloudTrail" from the notes.
