import { App } from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import {
  EB_INSTANCE_SECURITY_GROUP_ID_PARAMETER,
  PRIVATE_SUBNET_IDS_PARAMETER,
  PUBLIC_SUBNET_IDS_PARAMETER,
  VPC_ID_PARAMETER,
} from "../lib/config/network";
import {
  buildNetwork,
  networkOptionsFromContext,
  planNetwork,
} from "../lib/network-app";

const awsAccountId = "123456789012";
const vpcId = "vpc-0a1b2c3d4e5f67890";
const ebInstanceSecurityGroupId = "sg-0a1b2c3d4e5f67890";

const parameterValue = (template: Template, name: string) =>
  Object.values(template.findResources("AWS::SSM::Parameter")).find(
    (r) => r.Properties.Name === name,
  )?.Properties.Value;

describe("planNetwork", () => {
  test("creates a VPC by default, in the frontend region", () => {
    expect(planNetwork({ awsAccountId })).toEqual({
      awsAccountId,
      region: "us-east-1",
      stackName: "DlpAccessNext-Network",
      imported: undefined,
    });
  });

  test("adopts a VPC given its ID and security group", () => {
    expect(
      planNetwork({ awsAccountId, vpcId, ebInstanceSecurityGroupId }).imported,
    ).toEqual({ vpcId, ebInstanceSecurityGroupId });
  });

  test("reads the options from context", () => {
    const context: Record<string, string> = {
      "aws-account-id": awsAccountId,
      "vpc-id": vpcId,
      "eb-instance-sg-id": ebInstanceSecurityGroupId,
    };
    expect(networkOptionsFromContext((key) => context[key])).toEqual({
      awsAccountId,
      vpcId,
      ebInstanceSecurityGroupId,
    });
  });

  test.each([
    [{}, /Missing CDK context: pass -c aws-account-id/],
    [{ awsAccountId: "12345" }, /Invalid aws-account-id "12345"/],
    [{ awsAccountId, vpcId }, /together/],
    [{ awsAccountId, ebInstanceSecurityGroupId }, /together/],
    [
      { awsAccountId, vpcId: "vpc-xyz", ebInstanceSecurityGroupId },
      /Invalid vpc-id "vpc-xyz"/,
    ],
    [
      { awsAccountId, vpcId, ebInstanceSecurityGroupId: vpcId },
      /Invalid eb-instance-sg-id/,
    ],
  ])("rejects %p", (options, message) => {
    expect(() => planNetwork(options)).toThrow(message);
  });
});

describe("created network", () => {
  const stack = buildNetwork(new App(), { awsAccountId });
  const template = Template.fromStack(stack);

  test("is protected from deletion, in the frontend region", () => {
    expect(stack.stackName).toBe("DlpAccessNext-Network");
    expect(stack.terminationProtection).toBe(true);
    expect(stack.region).toBe("us-east-1");
    expect(stack.account).toBe(awsAccountId);
  });

  test("has public and private subnets in two AZs, with one NAT gateway", () => {
    template.resourceCountIs("AWS::EC2::VPC", 1);
    template.resourceCountIs("AWS::EC2::Subnet", 4);
    template.resourceCountIs("AWS::EC2::NatGateway", 1);
    template.resourceCountIs("AWS::EC2::InternetGateway", 1);
    template.hasResourceProperties("AWS::EC2::Subnet", {
      MapPublicIpOnLaunch: true,
    });
    expect(
      Object.values(template.findResources("AWS::EC2::Subnet")).filter(
        (r) => r.Properties.MapPublicIpOnLaunch === false,
      ),
    ).toHaveLength(2);
  });

  test("routes S3 and DynamoDB through free gateway endpoints", () => {
    template.resourceCountIs("AWS::EC2::VPCEndpoint", 2);
    template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
      VpcEndpointType: "Gateway",
      ServiceName: Match.objectLike({
        "Fn::Join": ["", Match.arrayWith([Match.stringLikeRegexp("\\.s3$")])],
      }),
    });
    template.hasResourceProperties("AWS::EC2::VPCEndpoint", {
      VpcEndpointType: "Gateway",
      ServiceName: Match.objectLike({
        "Fn::Join": [
          "",
          Match.arrayWith([Match.stringLikeRegexp("\\.dynamodb$")]),
        ],
      }),
    });
  });

  test("has an instance security group with no ingress", () => {
    const groups = Object.values(
      template.findResources("AWS::EC2::SecurityGroup"),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].Properties.SecurityGroupIngress).toBeUndefined();
    template.resourceCountIs("AWS::EC2::SecurityGroupIngress", 0);
  });

  test("publishes its IDs in SSM and as outputs", () => {
    template.resourceCountIs("AWS::SSM::Parameter", 4);
    expect(parameterValue(template, VPC_ID_PARAMETER)).toEqual({
      Ref: expect.stringMatching(/^Vpc/),
    });
    for (const name of [
      PRIVATE_SUBNET_IDS_PARAMETER,
      PUBLIC_SUBNET_IDS_PARAMETER,
    ]) {
      const value = parameterValue(template, name);
      expect(value["Fn::Join"][0]).toBe(",");
      expect(value["Fn::Join"][1]).toHaveLength(2);
    }
    expect(
      parameterValue(template, EB_INSTANCE_SECURITY_GROUP_ID_PARAMETER),
    ).toEqual({
      "Fn::GetAtt": [
        expect.stringMatching(/^EbInstanceSecurityGroup/),
        "GroupId",
      ],
    });
    for (const output of [
      "VpcId",
      "PrivateSubnetIds",
      "PublicSubnetIds",
      "EbInstanceSecurityGroupId",
    ]) {
      template.hasOutput(output, {});
    }
  });
});

describe("adopted network", () => {
  // Without cached context the lookups return CDK's dummy VPC, which has
  // public and private subnets.
  const stack = buildNetwork(new App(), {
    awsAccountId,
    vpcId,
    ebInstanceSecurityGroupId,
  });
  const template = Template.fromStack(stack);

  test("creates no network resources", () => {
    template.resourceCountIs("AWS::EC2::VPC", 0);
    template.resourceCountIs("AWS::EC2::Subnet", 0);
    template.resourceCountIs("AWS::EC2::NatGateway", 0);
    template.resourceCountIs("AWS::EC2::SecurityGroup", 0);
  });

  test("publishes the looked-up IDs in SSM", () => {
    // The dummy lookups' IDs, not the ones passed: a real synth resolves them.
    template.resourceCountIs("AWS::SSM::Parameter", 4);
    expect(parameterValue(template, VPC_ID_PARAMETER)).toMatch(/^vpc-/);
    expect(parameterValue(template, PRIVATE_SUBNET_IDS_PARAMETER)).toMatch(
      /^[^,]+,[^,]+$/,
    );
    expect(parameterValue(template, PUBLIC_SUBNET_IDS_PARAMETER)).toMatch(
      /^[^,]+,[^,]+$/,
    );
    expect(
      parameterValue(template, EB_INSTANCE_SECURITY_GROUP_ID_PARAMETER),
    ).toMatch(/^sg-/);
  });
});
