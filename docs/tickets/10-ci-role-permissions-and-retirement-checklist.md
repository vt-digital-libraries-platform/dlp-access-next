# 10: CI role permissions and retirement checklist

**What to build:** Someone setting up or auditing CI, or retiring the old deployment, can do it from `docs/deployment.md` alone.

1. **CI role permissions.** The GitHub OIDC role (`AWS_ROLE_ARN`) stays hand-made. The docs list what it needs for `frontend:*`: ECR push to `dlpnext`, Beanstalk application/version/environment operations, the Beanstalk storage bucket, Cognito user-pool clients, Secrets Manager `dlpnext/*`, Route 53 record changes, SSM parameter reads, and `iam:PassRole` on the backend's instance and service roles.
2. **Retirement checklist, done by hand after cutover:** the old `dlp-access-next` EB application and its `pr-*` environments, the `dev-env-sc` configuration template, the `dlp-access-next/dev` ECR repository, the `ci/dlp-access-next/deploy-app-secrets` secret, and any Route 53 records the old preview workflow created.

**Blocked by:** 09

**Status:** ready-for-agent

- [ ] The permissions list is checked against a real CI run of 09 (deploy and destroy)
- [ ] Each checklist item has the command to find it and the command to delete it
- [ ] The checklist says to confirm nothing still references an item before deleting it

## Evidence from ticket 09 (2026-12-11)

PR #28 ran both preview workflows with the current hand-made CI role. `frontend:deploy` succeeded: the preview served dev data. `frontend:destroy` on close removed both the DNS record and the `dlpnext-whunter-feature-docker-deploy` environment. So the role as it is today already has what `frontend:*` needs. The CloudTrail events of those two runs (or the role's attached policies) are the place to check the documented list against.
