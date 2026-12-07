import * as fs from "fs";
import * as path from "path";
import { awsJson, CommandRunner } from "../command-runner";
import {
  ebInstanceProfileName,
  ebServiceRoleArnParameterName,
  graphqlApiUrlParameterName,
  identityProviderParameterName,
  userPoolIdParameterName,
} from "../config/environments";
import {
  APP_SETTINGS_KEYS,
  CALLBACK_PATH,
  CONTAINER_PORT,
  DEFAULT_REP_TYPE,
  FRONTEND_APPLICATION,
  LOCAL_ORIGIN,
  onPlatformBranch,
  PLATFORM_BRANCH,
} from "../config/web";
import {
  BACKEND_ENV_TAG,
  BRANCH_TAG,
  describeEnvironment,
  Environment,
  eventsHint,
  LAUNCHED,
  readTags,
  REP_TYPE_TAG,
  UPDATED,
  Waiter,
  waitForEnvironment,
} from "./environment";
import { ensureApplication, FrontendNames, FrontendPlan } from "./frontend";
import { ensureImage, FrontendImage, withWorkDir } from "./image";
import {
  findAppSettings,
  findHostedZone,
  findSecret,
  findSolutionStack,
  readParameters,
} from "./lookups";

/** What the frontend needs from its backend, read from the backend's SSM parameters. */
interface Backend {
  readonly apiUrl: string;
  readonly userPoolId: string;
  readonly identityProvider: string;
  readonly serviceRoleArn: string;
  readonly instanceProfile: string;
}

interface Client {
  readonly clientId: string;
  readonly clientSecret: string;
}

/**
 * Deploys the commit's image to the plan's frontend, building and pushing it
 * first unless the repository has it. A branch without a frontend gets one
 * end to end: Cognito client, secret, Beanstalk environment and DNS record.
 * Everything is read, and every refusal made, before anything changes.
 */
export function deployFrontend(
  plan: FrontendPlan,
  image: FrontendImage,
  run: CommandRunner,
  log: (text: string) => void,
): void {
  const existing = describeEnvironment(plan, run);
  if (existing) {
    redeploy(plan, existing, image, run, log);
    return;
  }

  const backend = readBackend(plan, run);
  const clientId = findClient(plan, backend, run);
  const hostedZoneId = findHostedZone(run);
  const secretExists = checkSecret(plan, run);
  const solutionStack = findSolutionStack(run);
  const appSettingsArn = findAppSettings(run);

  ensureImage(image, run, log);
  ensureApplication(backend.serviceRoleArn, run);
  let client: Client;
  if (clientId === undefined) {
    client = createClient(plan, backend, run);
    log(`Created Cognito client ${client.clientId}.`);
  } else {
    client = readClient(backend, clientId, run);
    log(`Reusing Cognito client ${client.clientId}.`);
  }

  withWorkDir((workDir) => {
    const secretArn = writeSecret(plan, client, secretExists, workDir, run);
    const { label } = ensureVersion(plan, image, workDir, run, log);
    log(`Creating ${plan.environmentName} from ${label}...`);
    createEnvironment(
      plan,
      backend,
      client,
      secretArn,
      appSettingsArn,
      label,
      solutionStack,
      run,
    );
  });
  waitForEnvironment(plan, LAUNCHED, run);
  const environment = describeEnvironment(plan, run);
  if (!environment) {
    throw new Error(`${plan.environmentName} disappeared while launching`);
  }
  upsertRecord(plan, hostedZoneId, environment.CNAME, run);
  log(
    `${plan.environmentName} is ${environment.Status} (health ${environment.Health}) at ${environment.CNAME}.\n` +
      `${plan.appUrl} points at it.`,
  );
}

/** The version label for a commit, `<slug>-<short SHA>`. */
export function versionLabel(plan: FrontendPlan, commit: string): string {
  return `${plan.slug}-${commit.slice(0, 7)}`;
}

/**
 * Updates the branch's existing frontend to the commit's version, creating
 * the version when the application doesn't have it yet. The settings,
 * Cognito client and secret stay as they are. The DNS record is upserted
 * again, since a first deploy cut short after creating the environment never
 * wrote it.
 */
function redeploy(
  plan: FrontendPlan,
  existing: Environment,
  image: FrontendImage,
  run: CommandRunner,
  log: (text: string) => void,
): void {
  const tags = checkTags(plan, existing, run);
  checkPlatform(plan, existing);
  checkRepType(plan, tags);
  const hostedZoneId = findHostedZone(run);
  const environment = waitUntilReady(plan, existing, run, log);
  ensureImage(image, run, log);
  upsertRecord(plan, hostedZoneId, environment.CNAME, run);
  const { label, reused } = withWorkDir((workDir) =>
    ensureVersion(plan, image, workDir, run, log),
  );
  log(
    `Deploying ${reused ? "the existing version " : ""}${label} to ${plan.environmentName}...`,
  );
  // Only the version changes: an option setting passed here would take
  // precedence over .ebextensions and freeze that option.
  const { DateUpdated } = awsJson(run, [
    "elasticbeanstalk",
    "update-environment",
    "--application-name",
    FRONTEND_APPLICATION,
    "--environment-name",
    plan.environmentName,
    "--version-label",
    label,
  ]);
  waitForEnvironment(plan, UPDATED, run);
  const deployed = describeEnvironment(plan, run);
  if (!deployed) {
    throw new Error(`${plan.environmentName} disappeared while deploying`);
  }
  // The waiter only waits for Ready, which a failed deployment also ends in.
  const errors = updateErrors(plan, DateUpdated, run);
  if (errors.length > 0) {
    throw new Error(
      `${plan.environmentName} failed to deploy ${label}:\n` +
        errors.map((message) => `  ${message}\n`).join("") +
        eventsHint(plan),
    );
  }
  if (deployed.VersionLabel !== label) {
    throw new Error(
      `${plan.environmentName} is running ${deployed.VersionLabel ?? "no version"}, not ${label}: the update failed.\n` +
        eventsHint(plan),
    );
  }
  log(
    `${plan.environmentName} is running ${deployed.VersionLabel} (${deployed.Status}, health ${deployed.Health}) at ${plan.appUrl}.`,
  );
}

/**
 * The messages of the ERROR events the environment logged since `since`, when
 * its update started. Any of them means the deployment failed, as `eb deploy`
 * treated them.
 */
function updateErrors(
  plan: FrontendPlan,
  since: string,
  run: CommandRunner,
): string[] {
  return (
    awsJson(run, [
      "elasticbeanstalk",
      "describe-events",
      "--application-name",
      FRONTEND_APPLICATION,
      "--environment-name",
      plan.environmentName,
      "--start-time",
      since,
      "--severity",
      "ERROR",
    ]).Events as { Message: string }[]
  ).map(({ Message }) => Message);
}

/** What a redeploy waits through before the environment can take a deploy. */
const PENDING: Record<string, Waiter> = {
  [LAUNCHED.pendingStatus]: LAUNCHED,
  [UPDATED.pendingStatus]: UPDATED,
};

/**
 * The environment once it is Ready, waiting first if it is still launching,
 * e.g. after a first deploy cut short, or updating. Any other status, such as
 * Terminating, is refused: Beanstalk would reject the update.
 */
function waitUntilReady(
  plan: FrontendPlan,
  environment: Environment,
  run: CommandRunner,
  log: (text: string) => void,
): Environment {
  let current: Environment | undefined = environment;
  const waiter = PENDING[current.Status];
  if (waiter) {
    log(`${plan.environmentName} is ${current.Status}; waiting for it...`);
    waitForEnvironment(plan, waiter, run);
    current = describeEnvironment(plan, run);
  }
  if (!current) {
    throw new Error(
      `${plan.environmentName} disappeared while ${environment.Status.toLowerCase()}: deploy again to create it`,
    );
  }
  if (current.Status !== "Ready") {
    throw new Error(
      `${plan.environmentName} is ${current.Status}, so it can't take a deploy. ` +
        `Wait for it to settle and deploy again.\n${eventsHint(plan)}`,
    );
  }
  return current;
}

/**
 * Refuses an environment whose tags don't match the request. A different
 * branch means two branch names share the slug; a different backend means
 * the frontend's Cognito client is on another backend's pool. There is no
 * override: the frontend has to be destroyed and recreated.
 */
function checkTags(
  plan: FrontendPlan,
  environment: Environment,
  run: CommandRunner,
): Map<string, string> {
  const tags = readTags(environment, run);
  const recreate = `Destroy the frontend and deploy again to recreate it for branch ${JSON.stringify(plan.branch)} on backend env ${JSON.stringify(plan.backendEnv)}.`;
  const missing = [BRANCH_TAG, BACKEND_ENV_TAG].filter((key) => !tags.has(key));
  if (missing.length > 0) {
    throw new Error(
      `${plan.environmentName} has no ${missing.join(" or ")} tag, so it can't be checked as the frontend for this branch and backend: ` +
        `it wasn't created by frontend:deploy.\n${recreate}`,
    );
  }
  const shown = (key: string) => JSON.stringify(tags.get(key));
  if (tags.get(BRANCH_TAG) !== plan.branch) {
    throw new Error(
      `${plan.environmentName} is the frontend for branch ${shown(BRANCH_TAG)}, not ${JSON.stringify(plan.branch)}: ` +
        `the two branch names share the slug ${plan.slug}.\n${recreate}`,
    );
  }
  if (tags.get(BACKEND_ENV_TAG) !== plan.backendEnv) {
    throw new Error(
      `${plan.environmentName} uses backend env ${shown(BACKEND_ENV_TAG)}, not ${JSON.stringify(plan.backendEnv)}, ` +
        `and its Cognito client is on that backend's user pool.\n${recreate}`,
    );
  }
  return tags;
}

/** The site an existing frontend serves, which a redeploy keeps. */
export interface ExistingSite {
  readonly repType: string;
  /**
   * Whether the environment has the dlpnext:rep-type tag. One created before
   * `--rep-type` has none, and no REP_TYPE: the app uses its default.
   */
  readonly tagged: boolean;
}

/**
 * Refuses, changing nothing, a branch whose frontend can't take the image or
 * serves another site than `--rep-type` names, so the refusal comes before
 * the prompt, and returns the site an existing frontend serves.
 * `deployFrontend` checks again.
 */
export function checkExistingFrontend(
  plan: FrontendPlan,
  run: CommandRunner,
): ExistingSite | undefined {
  const existing = describeEnvironment(plan, run);
  if (!existing) {
    return undefined;
  }
  checkPlatform(plan, existing);
  return checkRepType(plan, readTags(existing, run));
}

/**
 * The site the environment serves, refusing a `--rep-type` that names
 * another: REP_TYPE is set only when the environment is created, so a
 * redeploy can't change it.
 */
function checkRepType(
  plan: FrontendPlan,
  tags: Map<string, string>,
): ExistingSite {
  const tagged = tags.get(REP_TYPE_TAG);
  const site = {
    repType: tagged ?? DEFAULT_REP_TYPE,
    tagged: tagged !== undefined,
  };
  if (plan.repTypeChosen && plan.repType !== site.repType) {
    throw new Error(
      `${plan.environmentName} serves site ${JSON.stringify(site.repType)}, not ${JSON.stringify(plan.repType)}: ` +
        `REP_TYPE is set when a frontend is created, and a redeploy keeps it.\n` +
        `To change it, destroy the frontend, then deploy it again:\n` +
        `  npm run frontend:destroy -- --backend-env ${plan.backendEnv} --branch ${plan.branch}\n` +
        `  npm run frontend:deploy -- --backend-env ${plan.backendEnv} --branch ${plan.branch} --rep-type ${plan.repType}\n` +
        `Its URL, ${plan.appUrl}, stays the same; its Cognito client ID changes.`,
    );
  }
  return site;
}

/**
 * Refuses an environment on another platform, such as the Node.js platform
 * frontends used before they ran a container: a version can't change it, and
 * there is no migration. Recreating the frontend keeps its URL.
 */
function checkPlatform(plan: FrontendPlan, environment: Environment): void {
  if (onPlatformBranch(environment.SolutionStackName)) {
    return;
  }
  throw new Error(
    `${plan.environmentName} runs on "${environment.SolutionStackName}", not ${PLATFORM_BRANCH.runtime} on ${PLATFORM_BRANCH.os}, ` +
      `so it can't run the app's container image.\n` +
      recreateOnPlatformBranch(plan, plan.backendEnv),
  );
}

/**
 * How to move a frontend off another platform, such as Node.js, onto the
 * platform branch: destroy it and deploy it again. `backendEnv` is the one
 * the frontend uses, when it is known.
 */
export function recreateOnPlatformBranch(
  names: Pick<FrontendNames, "branch" | "appUrl">,
  backendEnv = "<env>",
): string {
  return (
    `Destroy it, then deploy again to recreate it on ${PLATFORM_BRANCH.runtime}:\n` +
    `  npm run frontend:destroy -- --backend-env ${backendEnv} --branch ${names.branch}\n` +
    `  npm run frontend:deploy -- --backend-env ${backendEnv} --branch ${names.branch}\n` +
    `Its URL, ${names.appUrl}, stays the same; its Cognito client ID changes.`
  );
}

/** What the backend publishes in SSM for its frontends, read in one call. */
function readBackend(plan: FrontendPlan, run: CommandRunner): Backend {
  const env = plan.backendEnv;
  const [apiUrl, userPoolId, identityProvider, serviceRoleArn] = readParameters(
    run,
    [
      graphqlApiUrlParameterName(env),
      userPoolIdParameterName(env),
      identityProviderParameterName(env),
      ebServiceRoleArnParameterName(env),
    ],
    `Is backend env ${JSON.stringify(env)} deployed? Deploy it with npm run deploy, then deploy the frontend again.`,
  );
  return {
    apiUrl,
    userPoolId,
    identityProvider,
    serviceRoleArn,
    // A fixed name, owned by the backend's Api stack.
    instanceProfile: ebInstanceProfileName(env),
  };
}

/**
 * The ID of the client named after the environment on the backend's pool, if
 * there is one. Cognito allows duplicate names, so more than one is refused.
 */
function findClient(
  plan: FrontendPlan,
  backend: Backend,
  run: CommandRunner,
): string | undefined {
  // No --max-results: passing it turns off the CLI's pagination, and every
  // page is needed to spot a duplicate.
  const matches = (
    awsJson(run, [
      "cognito-idp",
      "list-user-pool-clients",
      "--user-pool-id",
      backend.userPoolId,
    ]).UserPoolClients as { ClientId: string; ClientName: string }[]
  ).filter(({ ClientName }) => ClientName === plan.environmentName);
  if (matches.length > 1) {
    throw new Error(
      `${matches.length} Cognito clients on user pool ${backend.userPoolId} are named ${plan.environmentName} ` +
        `(${matches.map(({ ClientId }) => ClientId).join(", ")}): delete all but one, then deploy again`,
    );
  }
  return matches[0]?.ClientId;
}

/**
 * A confidential client for the authorization code flow, as src/lib/auth.ts
 * expects, signing in only through the backend's identity provider. No
 * explicit auth flows are passed, so Cognito applies its defaults.
 */
function createClient(
  plan: FrontendPlan,
  backend: Backend,
  run: CommandRunner,
): Client {
  const origins = [plan.appUrl, LOCAL_ORIGIN];
  const { ClientId, ClientSecret } = awsJson(run, [
    "cognito-idp",
    "create-user-pool-client",
    "--user-pool-id",
    backend.userPoolId,
    "--client-name",
    plan.environmentName,
    "--generate-secret",
    "--allowed-o-auth-flows-user-pool-client",
    "--allowed-o-auth-flows",
    "code",
    "--allowed-o-auth-scopes",
    "openid",
    "email",
    "--supported-identity-providers",
    backend.identityProvider,
    "--callback-urls",
    ...origins.map((origin) => `${origin}${CALLBACK_PATH}`),
    "--logout-urls",
    ...origins.map((origin) => `${origin}/`),
  ]).UserPoolClient;
  return { clientId: ClientId, clientSecret: ClientSecret };
}

/** The existing client, with its secret. */
function readClient(
  backend: Backend,
  clientId: string,
  run: CommandRunner,
): Client {
  const { ClientSecret } = awsJson(run, [
    "cognito-idp",
    "describe-user-pool-client",
    "--user-pool-id",
    backend.userPoolId,
    "--client-id",
    clientId,
  ]).UserPoolClient;
  return { clientId, clientSecret: ClientSecret };
}

/**
 * Whether the secret exists. One scheduled for deletion is refused, since it
 * holds the name: a destroy's force-delete finishes within seconds, and
 * anything else has to be restored or deleted by hand.
 */
function checkSecret(plan: FrontendPlan, run: CommandRunner): boolean {
  const state = findSecret(plan, run);
  if (state === "deleting") {
    throw new Error(
      `The secret ${plan.secretName} is scheduled for deletion, so a new one can't take its name.\n` +
        `If frontend:destroy just deleted it, deploy again in a minute. Otherwise restore it with: ` +
        `aws secretsmanager restore-secret --secret-id ${plan.secretName}`,
    );
  }
  return state === "live";
}

/**
 * Creates or updates the secret holding the client secret, and returns its
 * ARN. The value goes through a file readable only by the user, never on a
 * command line.
 */
function writeSecret(
  plan: FrontendPlan,
  client: Client,
  exists: boolean,
  workDir: string,
  run: CommandRunner,
): string {
  const valueFile = path.join(workDir, "client-secret");
  fs.writeFileSync(valueFile, client.clientSecret, { mode: 0o600 });
  const secretString = `file://${valueFile}`;
  try {
    return awsJson(
      run,
      exists
        ? [
            "secretsmanager",
            "put-secret-value",
            "--secret-id",
            plan.secretName,
            "--secret-string",
            secretString,
          ]
        : [
            "secretsmanager",
            "create-secret",
            "--name",
            plan.secretName,
            "--description",
            `Cognito app client secret for ${plan.environmentName}`,
            "--secret-string",
            secretString,
          ],
    ).ARN as string;
  } finally {
    fs.rmSync(valueFile, { force: true });
  }
}

/**
 * How a version's description starts when its bundle runs an image. Versions
 * from before frontends ran a container have the same labels, but bundle the
 * whole source for the Node.js platform.
 */
const IMAGE_VERSION_PREFIX = "Docker image ";

/**
 * The commit whose image a version runs, from its description, or undefined
 * for a version that doesn't run one, such as a Node.js platform version.
 */
export function versionCommit(
  description: string | undefined,
): string | undefined {
  if (!description?.startsWith(IMAGE_VERSION_PREFIX)) {
    return undefined;
  }
  return /^[0-9a-f]{40}\b/.exec(
    description.slice(IMAGE_VERSION_PREFIX.length),
  )?.[0];
}

/**
 * Makes sure the application has the commit's version, which runs its image,
 * and returns its label and whether it was already there. A version with the
 * label from before frontends ran a container is deleted and recreated:
 * nothing can be running it, since the label names this branch, whose
 * environment is new or on Docker.
 */
function ensureVersion(
  plan: FrontendPlan,
  image: FrontendImage,
  workDir: string,
  run: CommandRunner,
  log: (text: string) => void,
): { label: string; reused: boolean } {
  const label = versionLabel(plan, image.commit);
  const [existing] = awsJson(run, [
    "elasticbeanstalk",
    "describe-application-versions",
    "--application-name",
    FRONTEND_APPLICATION,
    "--version-labels",
    label,
  ]).ApplicationVersions as { Description?: string }[];
  if (existing?.Description?.startsWith(IMAGE_VERSION_PREFIX)) {
    return { label, reused: true };
  }
  if (existing) {
    log(`Replacing ${label}, a version from the Node.js platform...`);
    run("aws", [
      "elasticbeanstalk",
      "delete-application-version",
      "--application-name",
      FRONTEND_APPLICATION,
      "--version-label",
      label,
      "--delete-source-bundle",
    ]);
  }
  createVersion(plan, image, label, workDir, run);
  return { label, reused: false };
}

/**
 * The paths of the commit a source bundle ships besides `Dockerrun.aws.json`:
 * the settings every frontend shares, and nginx's HTTPS redirect. The app
 * itself is in the image.
 */
export const BUNDLED_PATHS = [".ebextensions", ".platform/nginx"];

/**
 * Writes the source bundle that runs the image: a zip of `Dockerrun.aws.json`
 * and the commit's `BUNDLED_PATHS`. `workDir` holds `Dockerrun.aws.json`
 * meanwhile.
 */
export function writeSourceBundle(
  image: Pick<FrontendImage, "commit" | "uri">,
  bundle: string,
  workDir: string,
  run: CommandRunner,
): void {
  const dockerrun = path.join(workDir, "Dockerrun.aws.json");
  fs.writeFileSync(
    dockerrun,
    JSON.stringify(
      {
        AWSEBDockerrunVersion: "1",
        Image: { Name: image.uri, Update: "true" },
        Ports: [{ ContainerPort: CONTAINER_PORT }],
      },
      null,
      2,
    ),
  );
  try {
    // --add-file puts the file at the root of the archive, by its name.
    run("git", [
      "archive",
      "--format=zip",
      `--output=${bundle}`,
      `--add-file=${dockerrun}`,
      image.commit,
      "--",
      ...BUNDLED_PATHS,
    ]);
  } finally {
    fs.rmSync(dockerrun, { force: true });
  }
}

/** Creates the application version `label`, which runs the commit's image. */
function createVersion(
  plan: FrontendPlan,
  image: FrontendImage,
  label: string,
  workDir: string,
  run: CommandRunner,
): void {
  const bundle = path.join(workDir, `${label}.zip`);
  writeSourceBundle(image, bundle, workDir, run);
  const bucket = awsJson(run, ["elasticbeanstalk", "create-storage-location"])
    .S3Bucket as string;
  const key = `${FRONTEND_APPLICATION}/${label}.zip`;
  run("aws", ["s3", "cp", bundle, `s3://${bucket}/${key}`]);
  run("aws", [
    "elasticbeanstalk",
    "create-application-version",
    "--application-name",
    FRONTEND_APPLICATION,
    "--version-label",
    label,
    "--description",
    // At most 200 characters: the full branch name can be up to 256.
    `${IMAGE_VERSION_PREFIX}${image.commit} of ${plan.branch}`.slice(0, 200),
    "--source-bundle",
    `S3Bucket=${bucket},S3Key=${key}`,
  ]);
}

/**
 * The option settings set when an environment is created: only the ones that
 * vary by branch or backend. Settings every frontend shares live in
 * `.ebextensions`, and must never be set here: a directly applied setting
 * takes precedence over `.ebextensions` and would freeze that option.
 */
function dynamicSettings(
  plan: FrontendPlan,
  backend: Backend,
  client: Client,
  secretArn: string,
  appSettingsArn: string,
): { Namespace: string; OptionName: string; Value: string }[] {
  const settings: [string, string, string][] = [
    // Beanstalk picks the load balancer only from settings passed when the
    // environment is created and ignores these in .ebextensions, defaulting
    // to a classic load balancer. They can't change afterwards anyway.
    ["aws:elasticbeanstalk:environment", "EnvironmentType", "LoadBalanced"],
    ["aws:elasticbeanstalk:environment", "LoadBalancerType", "application"],
    ["aws:elbv2:listener:443", "SSLCertificateArns", plan.certificate],
    [
      "aws:autoscaling:launchconfiguration",
      "IamInstanceProfile",
      backend.instanceProfile,
    ],
    ["aws:elasticbeanstalk:environment", "ServiceRole", backend.serviceRoleArn],
    ["aws:ec2:instances", "InstanceTypes", plan.instanceType],
    ...Object.entries({
      APPSYNC_API_URL: backend.apiUrl,
      AWS_REGION: plan.region,
      COGNITO_ISSUER: `https://cognito-idp.${plan.region}.amazonaws.com/${backend.userPoolId}`,
      COGNITO_CLIENT_ID: client.clientId,
      COGNITO_IDENTITY_PROVIDER: backend.identityProvider,
      // The origin the browser uses; the server only sees the proxy's.
      APP_BASE_URL: plan.appUrl,
      REP_TYPE: plan.repType,
    }).map(([name, value]): [string, string, string] => [
      "aws:elasticbeanstalk:application:environment",
      name,
      value,
    ]),
    // Beanstalk reads the secret with the instance role and hands it to the
    // app as an environment variable, so it never appears in plain text.
    [
      "aws:elasticbeanstalk:application:environmentsecrets",
      "COGNITO_CLIENT_SECRET",
      secretArn,
    ],
    // Each key of the account's app settings, by `<ARN>:<key>` reference,
    // which needs a platform version from 13 Jan 2026 or later.
    ...APP_SETTINGS_KEYS.map((key): [string, string, string] => [
      "aws:elasticbeanstalk:application:environmentsecrets",
      key,
      `${appSettingsArn}:${key}`,
    ]),
  ];
  return settings.map(([Namespace, OptionName, Value]) => ({
    Namespace,
    OptionName,
    Value,
  }));
}

function createEnvironment(
  plan: FrontendPlan,
  backend: Backend,
  client: Client,
  secretArn: string,
  appSettingsArn: string,
  label: string,
  solutionStack: string,
  run: CommandRunner,
): void {
  run("aws", [
    "elasticbeanstalk",
    "create-environment",
    "--application-name",
    FRONTEND_APPLICATION,
    "--environment-name",
    plan.environmentName,
    // Makes the Beanstalk endpoint predictable.
    "--cname-prefix",
    plan.environmentName,
    "--version-label",
    label,
    "--solution-stack-name",
    solutionStack,
    "--tags",
    JSON.stringify([
      { Key: BRANCH_TAG, Value: plan.branch },
      { Key: BACKEND_ENV_TAG, Value: plan.backendEnv },
      { Key: REP_TYPE_TAG, Value: plan.repType },
    ]),
    "--option-settings",
    JSON.stringify(
      dynamicSettings(plan, backend, client, secretArn, appSettingsArn),
    ),
  ]);
}

/** Points the branch's domain name at the environment's Beanstalk endpoint. */
function upsertRecord(
  plan: FrontendPlan,
  hostedZoneId: string,
  endpoint: string,
  run: CommandRunner,
): void {
  run("aws", [
    "route53",
    "change-resource-record-sets",
    "--hosted-zone-id",
    hostedZoneId,
    "--change-batch",
    JSON.stringify({
      Changes: [
        {
          Action: "UPSERT",
          ResourceRecordSet: {
            Name: plan.domainName,
            Type: "CNAME",
            TTL: 300,
            ResourceRecords: [{ Value: endpoint }],
          },
        },
      ],
    }),
  ]);
}
