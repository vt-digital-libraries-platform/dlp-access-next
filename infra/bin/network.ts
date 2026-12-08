#!/usr/bin/env node
// The account's network stack, deployed apart from the backends, once per account:
//   npm run network -- deploy -c aws-account-id=$ACCOUNT
// Takes any cdk command (diff, deploy, destroy) and its flags.
import * as cdk from "aws-cdk-lib";
import { buildNetwork, networkOptionsFromContext } from "../lib/network-app";

const app = new cdk.App();
buildNetwork(
  app,
  networkOptionsFromContext((key) => app.node.tryGetContext(key)),
);
