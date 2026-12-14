import {
  CfnOutput,
  Duration,
  RemovalPolicy,
  Stack,
  StackProps,
} from "aws-cdk-lib";
import * as ecr from "aws-cdk-lib/aws-ecr";
import { Construct } from "constructs";
import { FRONTEND_REPOSITORY, MAX_APPLICATION_VERSIONS } from "../config/web";

/**
 * What every frontend in the account shares: the ECR repository their images
 * are pushed to. Deployed once per account with `-c shared=true`, never with a
 * backend, so destroying a backend can't delete the account's images. The
 * repository is kept if the stack is deleted.
 */
export class SharedStack extends Stack {
  readonly repository: ecr.Repository;

  constructor(scope: Construct, id: string, props: StackProps) {
    super(scope, id, props);

    this.repository = new ecr.Repository(this, "FrontendRepository", {
      repositoryName: FRONTEND_REPOSITORY,
      // An image is tagged with its commit SHA, which never names another image.
      imageTagMutability: ecr.TagMutability.IMMUTABLE,
      imageScanOnPush: true,
      removalPolicy: RemovalPolicy.RETAIN,
      lifecycleRules: [
        {
          rulePriority: 1,
          description: "Expire untagged images after a day",
          tagStatus: ecr.TagStatus.UNTAGGED,
          maxImageAge: Duration.days(1),
        },
        {
          rulePriority: 2,
          description: `Keep the newest ${MAX_APPLICATION_VERSIONS} tagged images, as many as the Beanstalk application keeps versions`,
          tagStatus: ecr.TagStatus.TAGGED,
          tagPatternList: ["*"],
          maxImageCount: MAX_APPLICATION_VERSIONS,
        },
      ],
    });

    new CfnOutput(this, "RepositoryUri", {
      value: this.repository.repositoryUri,
    });
  }
}
