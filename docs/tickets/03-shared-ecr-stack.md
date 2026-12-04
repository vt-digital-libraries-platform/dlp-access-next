# 03: Shared ECR stack

**What to build:** Each account has one image repository for frontends, owned by CDK in a new account-level stack, `DlpAccessNext-Shared`. `npm run deploy -- -c shared=true -c aws-account-id=$ACCOUNT` synthesizes and deploys only that stack: no `backend-env` or `user-pool-id` needed. The deploy check lists it as create/update/busy and warns about a wrong account, like the backend stacks. Backend deploys and `cdk destroy --all` for a backend never include it, so destroying a backend can't delete the account's images.

The repository is named `dlpnext` (after the Beanstalk application), has immutable tags and scan on push, expires untagged images after 1 day, keeps the newest 200 tagged images (the Beanstalk version cap), and is retained when the stack is deleted.

**Blocked by:** None (can start immediately)

**Status:** ready-for-agent

- [ ] With `-c shared=true` the app contains only `DlpAccessNext-Shared`
- [ ] Without it, the app contains only the backend stacks, unchanged
- [ ] Repository `dlpnext`: immutable tags, scan on push, `RETAIN`
- [ ] Lifecycle rules: untagged expire after 1 day; newest 200 tagged kept
- [ ] The deploy check and confirmation prompt handle the shared stack
- [ ] Tests cover the synthesized stack and the shared/backend separation
- [ ] `docs/deployment.md` has a "Shared stack (once per account)" section
