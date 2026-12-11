import { CfnOutput, Fn, Stack, StackProps } from "aws-cdk-lib";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as ssm from "aws-cdk-lib/aws-ssm";
import { Construct } from "constructs";
import {
  EB_INSTANCE_SECURITY_GROUP_ID_PARAMETER,
  NETWORK,
  PRIVATE_SUBNET_IDS_PARAMETER,
  PUBLIC_SUBNET_IDS_PARAMETER,
  VPC_ID_PARAMETER,
} from "../config/network";

/** An existing VPC and instance security group to adopt instead of creating them. */
export interface ImportedNetwork {
  readonly vpcId: string;
  readonly ebInstanceSecurityGroupId: string;
}

export interface NetworkStackProps extends StackProps {
  /** Omit to create the VPC and security group. */
  readonly imported?: ImportedNetwork;
}

/**
 * The account's private VPC for the Beanstalk instances, shared by every
 * environment in the account: public subnets for the load balancers,
 * private subnets (outbound through one NAT gateway) for the instances,
 * and the security group attached to every instance.
 *
 * Either creates the VPC or looks up an existing one. Both ways publish its
 * IDs in SSM parameters, which is where the deploy tooling finds them.
 */
export class NetworkStack extends Stack {
  readonly vpc: ec2.IVpc;
  readonly ebInstanceSecurityGroup: ec2.ISecurityGroup;

  constructor(scope: Construct, id: string, props: NetworkStackProps) {
    super(scope, id, props);
    const { imported } = props;

    if (imported) {
      this.vpc = ec2.Vpc.fromLookup(this, "Vpc", { vpcId: imported.vpcId });
      this.ebInstanceSecurityGroup = ec2.SecurityGroup.fromLookupById(
        this,
        "EbInstanceSecurityGroup",
        imported.ebInstanceSecurityGroupId,
      );
    } else {
      const vpc = new ec2.Vpc(this, "Vpc", {
        vpcName: NETWORK.vpcName,
        maxAzs: NETWORK.maxAzs,
        natGateways: NETWORK.natGateways,
        subnetConfiguration: [
          { name: "public", subnetType: ec2.SubnetType.PUBLIC },
          {
            name: "private-egress",
            subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
          },
        ],
      });
      this.vpc = vpc;
      // Free gateway endpoints keep S3 traffic (including ECR image layers,
      // which ECR serves from S3) and DynamoDB traffic off the NAT gateway's
      // per-GB charge.
      const privateSubnets = [
        { subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS },
      ];
      vpc.addGatewayEndpoint("S3GatewayEndpoint", {
        service: ec2.GatewayVpcEndpointAwsService.S3,
        subnets: privateSubnets,
      });
      vpc.addGatewayEndpoint("DynamoDbGatewayEndpoint", {
        service: ec2.GatewayVpcEndpointAwsService.DYNAMODB,
        subnets: privateSubnets,
      });
      // No ingress rules: Beanstalk lets the load balancer reach the
      // instances through the security group it makes for each environment.
      this.ebInstanceSecurityGroup = new ec2.SecurityGroup(
        this,
        "EbInstanceSecurityGroup",
        {
          vpc,
          description: "Attached to every dlp-access-next Beanstalk instance",
          allowAllOutbound: true,
        },
      );
    }

    const subnetIds = (subnets: ec2.ISubnet[], kind: string) => {
      if (subnets.length === 0) {
        throw new Error(
          `VPC ${imported?.vpcId ?? NETWORK.vpcName} has no ${kind} subnets: ` +
            "the instances need private subnets with outbound access and the load balancers public ones",
        );
      }
      return Fn.join(
        ",",
        subnets.map((subnet) => subnet.subnetId),
      );
    };
    const values: [string, string, string][] = [
      ["VpcId", VPC_ID_PARAMETER, this.vpc.vpcId],
      [
        "PrivateSubnetIds",
        PRIVATE_SUBNET_IDS_PARAMETER,
        subnetIds(this.vpc.privateSubnets, "private"),
      ],
      [
        "PublicSubnetIds",
        PUBLIC_SUBNET_IDS_PARAMETER,
        subnetIds(this.vpc.publicSubnets, "public"),
      ],
      [
        "EbInstanceSecurityGroupId",
        EB_INSTANCE_SECURITY_GROUP_ID_PARAMETER,
        this.ebInstanceSecurityGroup.securityGroupId,
      ],
    ];
    for (const [name, parameterName, value] of values) {
      new ssm.StringParameter(this, `${name}Parameter`, {
        parameterName,
        stringValue: value,
      });
      new CfnOutput(this, name, { value });
    }
  }
}
