import { FRONTEND_REGION } from "./web";

/**
 * Settings for the account's network stack: one private VPC per AWS account,
 * shared by every environment deployed there. Production's account has its
 * own; dev, pre-production and feature environments share theirs.
 *
 * The VPC lives in FRONTEND_REGION because the Beanstalk instances it hosts
 * live there.
 */
export const NETWORK = {
  stackName: "DlpAccessNext-Network",
  region: FRONTEND_REGION,
  vpcName: "dlp-access-next",
  maxAzs: 2,
  /**
   * One NAT gateway, in the first AZ, for both AZs' private subnets. If that
   * AZ goes down, instances in the other AZ lose outbound access too; 2 gives
   * each AZ its own at twice the cost.
   */
  natGateways: 1,
} as const;

// Names that tools deployed separately (frontends, the preview workflow) use
// to find the network, so they are fixed names rather than cross-stack
// references. They belong to the account, not to one environment.
const PARAMETER_PREFIX = "/dlp-access-next/network";

/** SSM parameter holding the shared VPC's ID. */
export const VPC_ID_PARAMETER = `${PARAMETER_PREFIX}/vpc-id`;

/**
 * SSM parameter holding the private subnet IDs, comma-separated: where the
 * Beanstalk instances go (`aws:ec2:vpc` `Subnets`).
 */
export const PRIVATE_SUBNET_IDS_PARAMETER = `${PARAMETER_PREFIX}/private-subnet-ids`;

/**
 * SSM parameter holding the public subnet IDs, comma-separated: where the
 * load balancers go (`aws:ec2:vpc` `ELBSubnets`).
 */
export const PUBLIC_SUBNET_IDS_PARAMETER = `${PARAMETER_PREFIX}/public-subnet-ids`;

/**
 * SSM parameter holding the ID of the security group attached to every
 * Beanstalk instance (`aws:autoscaling:launchconfiguration` `SecurityGroups`).
 */
export const EB_INSTANCE_SECURITY_GROUP_ID_PARAMETER = `${PARAMETER_PREFIX}/eb-instance-security-group-id`;
