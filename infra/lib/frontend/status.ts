import { awsJson, CommandError, CommandRunner } from "../command-runner";
import {
  FRONTEND_APPLICATION,
  FRONTEND_REGION,
  FRONTEND_REPOSITORY,
} from "../config/web";
import {
  BACKEND_ENV_TAG,
  BRANCH_TAG,
  describeEnvironment,
  Environment,
  readTags,
  REP_TYPE_TAG,
  TERMINATED,
  versionCommit,
} from "./environment";
import { FrontendNames } from "./frontend";

const APP_ENVIRONMENT = "aws:elasticbeanstalk:application:environment";

/** The container image a frontend runs, as far as its version tells. */
export type RunningImage =
  /** The version runs the image of `commit`, `<registry>/dlpnext:<commit>`. */
  | { readonly state: "image"; readonly commit: string; readonly uri: string }
  /** No version is running. */
  | { readonly state: "none" }
  /** The application doesn't list the running version. */
  | { readonly state: "unlisted"; readonly versionLabel: string }
  /** The version doesn't run an image, e.g. one for the Node.js platform. */
  | { readonly state: "not-image"; readonly versionLabel: string }
  /** Reading the version failed, e.g. without permission to describe it. */
  | {
      readonly state: "unreadable";
      readonly versionLabel: string;
      readonly reason: string;
    };

/**
 * What a developer needs to reach a frontend, or run its branch locally, and
 * what it is running. Anything an older environment may lack is optional.
 */
export interface FrontendStatus {
  readonly branch: string;
  readonly appUrl: string;
  /** The Beanstalk endpoint the branch's CNAME points at. */
  readonly endpoint: string;
  readonly status: string;
  readonly health: string;
  readonly versionLabel?: string;
  readonly image: RunningImage;
  /** The platform, e.g. `64bit Amazon Linux 2023 v4.7.0 running Docker`. */
  readonly platform?: string;
  /** The environment's `REP_TYPE` variable, the site the app serves. */
  readonly repType?: string;
  /** The site recorded in the dlpnext:rep-type tag when the frontend was created. */
  readonly repTypeTag?: string;
  /** The backend env the frontend was created for, from its tag. */
  readonly backendEnv?: string;
  readonly cognitoIssuer?: string;
  readonly cognitoClientId?: string;
  readonly cognitoIdentityProvider?: string;
  /** The name of the secret holding the client secret, never its value. */
  readonly secretName: string;
}

/**
 * The branch's frontend as it is deployed, or undefined when it has none.
 * Reads only the environment, its tags and its option settings: never the
 * secret or the Cognito client, so the client secret can't be printed.
 */
export function readFrontendStatus(
  names: FrontendNames,
  run: CommandRunner,
): FrontendStatus | undefined {
  const environment = describeEnvironment(names, run);
  // One that is terminating is on its way out, and its settings may be gone.
  if (!environment || environment.Status === TERMINATED.pendingStatus) {
    return undefined;
  }
  const tags = readTags(environment, run);
  const [configuration] = awsJson(run, [
    "elasticbeanstalk",
    "describe-configuration-settings",
    "--application-name",
    FRONTEND_APPLICATION,
    "--environment-name",
    names.environmentName,
  ]).ConfigurationSettings as {
    OptionSettings: { Namespace: string; OptionName: string; Value?: string }[];
  }[];
  const variable = (name: string) =>
    configuration?.OptionSettings.find(
      ({ Namespace, OptionName }) =>
        Namespace === APP_ENVIRONMENT && OptionName === name,
    )?.Value;
  return {
    branch: tags.get(BRANCH_TAG) ?? names.branch,
    appUrl: names.appUrl,
    endpoint: environment.CNAME,
    status: environment.Status,
    health: environment.Health,
    versionLabel: environment.VersionLabel,
    image: readRunningImage(environment, run),
    platform: environment.SolutionStackName,
    repType: variable("REP_TYPE"),
    repTypeTag: tags.get(REP_TYPE_TAG),
    backendEnv: tags.get(BACKEND_ENV_TAG),
    cognitoIssuer: variable("COGNITO_ISSUER"),
    cognitoClientId: variable("COGNITO_CLIENT_ID"),
    cognitoIdentityProvider: variable("COGNITO_IDENTITY_PROVIDER"),
    secretName: names.secretName,
  };
}

/**
 * The image the environment's version runs. The deploy names the commit in
 * the version's description, and its `Dockerrun.aws.json` runs the commit's
 * tag in the account's repository: in the environment's account and the
 * frontends' region.
 */
function readRunningImage(
  environment: Environment,
  run: CommandRunner,
): RunningImage {
  const versionLabel = environment.VersionLabel;
  if (versionLabel === undefined) {
    return { state: "none" };
  }
  let version: { Description?: string } | undefined;
  try {
    [version] = awsJson(run, [
      "elasticbeanstalk",
      "describe-application-versions",
      "--application-name",
      FRONTEND_APPLICATION,
      "--version-labels",
      versionLabel,
    ]).ApplicationVersions;
  } catch (error) {
    // The rest of the status doesn't need the version, e.g. without the
    // permission to describe it.
    if (!(error instanceof CommandError)) {
      throw error;
    }
    return {
      state: "unreadable",
      versionLabel,
      reason: error.message.trim(),
    };
  }
  if (!version) {
    return { state: "unlisted", versionLabel };
  }
  const commit = versionCommit(version.Description);
  if (commit === undefined) {
    return { state: "not-image", versionLabel };
  }
  // arn:aws:elasticbeanstalk:<region>:<account>:environment/<app>/<name>
  const account = environment.EnvironmentArn.split(":")[4];
  return {
    state: "image",
    commit,
    uri: `${account}.dkr.ecr.${FRONTEND_REGION}.amazonaws.com/${FRONTEND_REPOSITORY}:${commit}`,
  };
}
