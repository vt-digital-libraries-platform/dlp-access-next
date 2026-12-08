import { App } from "aws-cdk-lib";
import { NETWORK } from "./config/network";
import { ImportedNetwork, NetworkStack } from "./stacks/network-stack";

/**
 * Options for the network app (`bin/network.ts`), which deploys one network
 * stack per account, apart from the backend environments.
 */
export interface NetworkOptions {
  readonly awsAccountId?: string;
  /** An existing VPC to adopt; needs `ebInstanceSecurityGroupId` too. */
  readonly vpcId?: string;
  /** An existing security group, in that VPC, for the Beanstalk instances. */
  readonly ebInstanceSecurityGroupId?: string;
}

/** The validated options and the stack they produce. */
export interface NetworkPlan {
  readonly awsAccountId: string;
  readonly region: string;
  readonly stackName: string;
  /** Undefined when the stack creates the VPC. */
  readonly imported?: ImportedNetwork;
}

const ACCOUNT_PATTERN = /^\d{12}$/;
const VPC_ID_PATTERN = /^vpc-[0-9a-f]{8}([0-9a-f]{9})?$/;
const SECURITY_GROUP_ID_PATTERN = /^sg-[0-9a-f]{8}([0-9a-f]{9})?$/;

/** Reads the options from CDK context, given a lookup such as `tryGetContext`. */
export function networkOptionsFromContext(
  context: (key: string) => unknown,
): NetworkOptions {
  const str = (key: string) => {
    const value = context(key);
    return value === undefined ? undefined : String(value);
  };
  return {
    awsAccountId: str("aws-account-id"),
    vpcId: str("vpc-id"),
    ebInstanceSecurityGroupId: str("eb-instance-sg-id"),
  };
}

/** Validates the options. */
export function planNetwork(options: NetworkOptions): NetworkPlan {
  const { awsAccountId, vpcId, ebInstanceSecurityGroupId } = options;
  if (awsAccountId === undefined) {
    throw new Error(
      "Missing CDK context: pass -c aws-account-id=<AWS account ID>",
    );
  }
  if (!ACCOUNT_PATTERN.test(awsAccountId)) {
    throw new Error(
      `Invalid aws-account-id "${awsAccountId}": use a 12-digit AWS account ID`,
    );
  }
  if ((vpcId === undefined) !== (ebInstanceSecurityGroupId === undefined)) {
    throw new Error(
      "Pass -c vpc-id and -c eb-instance-sg-id together to adopt an existing VPC, or neither to create one",
    );
  }
  if (vpcId !== undefined && !VPC_ID_PATTERN.test(vpcId)) {
    throw new Error(
      `Invalid vpc-id "${vpcId}": use a VPC ID, such as vpc-0a1b2c3d4e5f67890`,
    );
  }
  if (
    ebInstanceSecurityGroupId !== undefined &&
    !SECURITY_GROUP_ID_PATTERN.test(ebInstanceSecurityGroupId)
  ) {
    throw new Error(
      `Invalid eb-instance-sg-id "${ebInstanceSecurityGroupId}": use a security group ID, such as sg-0a1b2c3d4e5f67890`,
    );
  }
  return {
    awsAccountId,
    region: NETWORK.region,
    stackName: NETWORK.stackName,
    imported:
      vpcId !== undefined && ebInstanceSecurityGroupId !== undefined
        ? { vpcId, ebInstanceSecurityGroupId }
        : undefined,
  };
}

/** Adds the network stack that `planNetwork` works out to the app. */
export function buildNetwork(app: App, options: NetworkOptions): NetworkStack {
  const plan = planNetwork(options);
  return new NetworkStack(app, plan.stackName, {
    env: { account: plan.awsAccountId, region: plan.region },
    description:
      "dlp-access-next: the account's private VPC for Beanstalk instances, shared by every environment in the account",
    terminationProtection: true,
    imported: plan.imported,
  });
}
