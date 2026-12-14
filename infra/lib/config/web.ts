/**
 * Settings for each frontend, and the rules that name and address a branch's
 * frontend. `frontend:deploy` and the backend's secret grant use them.
 */

/**
 * The platform branch the app's container image runs on. Only the branch is
 * pinned: a frontend is created on the branch's newest platform version,
 * since Beanstalk drops old versions from the ones it creates environments
 * on, and managed updates keep it current from then on. Bump it to move to
 * a new OS.
 */
export const PLATFORM_BRANCH = {
  os: "64bit Amazon Linux 2023",
  runtime: "Docker",
};

/**
 * The platform version of a solution stack on the platform branch, e.g.
 * [4, 7, 0] for `64bit Amazon Linux 2023 v4.7.0 running Docker`, or
 * undefined for a stack on another branch.
 */
function platformBranchVersion(stack: string): number[] | undefined {
  const prefix = `${PLATFORM_BRANCH.os} v`;
  const suffix = ` running ${PLATFORM_BRANCH.runtime}`;
  if (!stack.startsWith(prefix) || !stack.endsWith(suffix)) {
    return undefined;
  }
  const version = stack.slice(prefix.length, -suffix.length).split(".");
  return version.every((part) => /^\d+$/.test(part))
    ? version.map(Number)
    : undefined;
}

/** Whether a solution stack, e.g. an environment's, is on the platform branch. */
export function onPlatformBranch(stack: string): boolean {
  return platformBranchVersion(stack) !== undefined;
}

/**
 * The newest of the platform branch's solution stacks, e.g.
 * `64bit Amazon Linux 2023 v4.7.0 running Docker`, from the names
 * `list-available-solution-stacks` returns.
 */
export function latestSolutionStack(stacks: readonly string[]): string {
  const versions = stacks.flatMap((stack) => {
    const version = platformBranchVersion(stack);
    return version ? [{ stack, version }] : [];
  });
  if (versions.length === 0) {
    throw new Error(
      `Beanstalk has no solution stack for ${PLATFORM_BRANCH.runtime} on ${PLATFORM_BRANCH.os}: ` +
        `the platform branch may be retired, so update PLATFORM_BRANCH in infra/lib/config/web.ts`,
    );
  }
  const newer = (a: number[], b: number[]): boolean => {
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if ((a[i] ?? 0) !== (b[i] ?? 0)) {
        return (a[i] ?? 0) > (b[i] ?? 0);
      }
    }
    return false;
  };
  return versions.reduce((latest, candidate) =>
    newer(candidate.version, latest.version) ? candidate : latest,
  ).stack;
}

export const LOCAL_ORIGIN = "http://localhost:3000";
export const CALLBACK_PATH = "/authorize";

// Each branch is served at <branch slug>.<APP_DOMAIN>, by a record in the hosted
// zone HOSTED_ZONE, over HTTPS with an existing certificate covering
// *.<APP_DOMAIN>.
export const APP_DOMAIN = "dlp-access-dev.dlp.cloud.lib.vt.edu";
// The ACM certificate covering *.<APP_DOMAIN>, by ID only: the ARN is built
// from the deploy's account and the environment's region, so no account ID
// is stored here. `frontend:deploy --certificate <ARN>` overrides it.
export const CERTIFICATE_ID = "3163b25c-b6f5-4b23-8569-514064db7767";
export const HOSTED_ZONE = "dlp.cloud.lib.vt.edu";

/**
 * Turns a git branch name into the slug that names a frontend, e.g.
 * `user/Multi_Env` becomes `user-multi-env`.
 */
export function branchSlug(branch: string): string {
  return branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

// Beanstalk environment names are 4 to 40 characters.
const WEB_PREFIX = "dlpnext-";
const MAX_SLUG_LENGTH = 40 - WEB_PREFIX.length;

/** Name of the branch's Beanstalk environment. */
export function webResourceName(slug: string): string {
  checkSlugLength(slug, slug, "--branch <name>");
  return `${WEB_PREFIX}${slug}`;
}

function checkSlugLength(branch: string, slug: string, flag: string): void {
  if (!slug || slug.length > MAX_SLUG_LENGTH) {
    throw new Error(
      `Invalid branch "${branch}": after slugifying it must be 1 to ${MAX_SLUG_LENGTH} characters; pass a shorter ${flag}`,
    );
  }
}

// Git never allows these in a branch name, and the deploy scripts print the
// name before asking to confirm, where escape sequences could rewrite the screen.
const CONTROL_CHARACTERS = /[\x00-\x1f\x7f]/;

/**
 * Checks a branch name and returns its slug. `option` names the option in
 * errors, e.g. `branch`, and `flag` shows how to pass it.
 */
export function validBranchSlug(
  branch: string,
  option: string,
  flag: string,
): string {
  if (CONTROL_CHARACTERS.test(branch)) {
    throw new Error(
      `Invalid ${option} ${JSON.stringify(branch)}: a git branch name has no control characters`,
    );
  }
  const slug = branchSlug(branch);
  checkSlugLength(branch, slug, flag);
  return slug;
}

const CERTIFICATE_ARN_PATTERN =
  /^arn:aws:acm:([a-z0-9-]+):(\d{12}):certificate\/[0-9a-f-]+$/;

/** Checks that `arn` is an ACM certificate in the account and region. */
export function checkCertificateArn(
  arn: string,
  region: string,
  awsAccountId: string,
): void {
  const [, certificateRegion, certificateAccount] =
    CERTIFICATE_ARN_PATTERN.exec(arn) ?? [];
  if (certificateRegion === undefined) {
    throw new Error(`Invalid certificate "${arn}": use an ACM certificate ARN`);
  }
  if (certificateRegion !== region || certificateAccount !== awsAccountId) {
    throw new Error(
      `Invalid certificate "${arn}": the certificate must be in account ${awsAccountId} and ${region}, the environment's region`,
    );
  }
}

/**
 * Every frontend's secrets are named under this prefix, e.g.
 * `dlpnext/<slug>/cognito-client-secret`.
 */
export const FRONTEND_SECRET_PREFIX = "dlpnext/";

/**
 * The account's JSON secret of the app's settings for the APIs outside the
 * backend (rights statements, feedback), made by hand outside CDK. Every
 * frontend gets each of `APP_SETTINGS_KEYS` from it as an environment variable
 * of the same name. It is under `FRONTEND_SECRET_PREFIX`, so the backend's
 * instance role can read it. The data pages read the backend's own API
 * (`APPSYNC_API_URL`), not this secret.
 */
export const APP_SETTINGS_SECRET = `${FRONTEND_SECRET_PREFIX}app-settings`;

/** The keys `APP_SETTINGS_SECRET` must hold, each an environment variable the app reads. */
export const APP_SETTINGS_KEYS = [
  "RIGHTS_APPSYNC_GRAPHQL_ENDPOINT",
  "RIGHTS_APPSYNC_API_KEY",
  "FEEDBACK_API_ENDPOINT",
] as const;

/** The Secrets Manager secret holding the branch's Cognito client secret. */
export function frontendSecretName(slug: string): string {
  return `${FRONTEND_SECRET_PREFIX}${slug}/cognito-client-secret`;
}

/**
 * The site a frontend serves when `--rep-type` is left out: the app's own
 * default when `REP_TYPE` is unset (src/app/_utils/fetchUtils/repType.ts).
 */
export const DEFAULT_REP_TYPE = "federated";

/**
 * The region the shared Beanstalk application, and so every frontend, lives
 * in. A frontend can only attach to a backend in this region.
 */
export const FRONTEND_REGION = "us-east-1";

/** The Beanstalk application every frontend's environment lives in, one per account. */
export const FRONTEND_APPLICATION = "dlpnext";

/**
 * The ECR repository holding every frontend's images, one per account, named
 * after the Beanstalk application. The shared stack owns it.
 */
export const FRONTEND_REPOSITORY = FRONTEND_APPLICATION;

/**
 * The platform frontend images are built for: the `t3` instances' CPU
 * architecture, whatever the deploying machine's is.
 */
export const IMAGE_PLATFORM = "linux/amd64";

/** The port the app's container listens on (PORT in the Dockerfile). */
export const CONTAINER_PORT = 3000;

/**
 * Application versions the Beanstalk application keeps before the oldest are
 * deleted. The repository keeps as many tagged images, the newest by push.
 * Beanstalk never deletes a version an environment is running, but ECR may
 * expire its image once 200 newer ones are pushed, so a frontend left on an
 * old version for that long needs a redeploy before it can replace instances.
 */
export const MAX_APPLICATION_VERSIONS = 200;

/** The default certificate's ARN in the deploying account and region. */
export function defaultCertificateArn(
  region: string,
  awsAccountId: string,
): string {
  return `arn:aws:acm:${region}:${awsAccountId}:certificate/${CERTIFICATE_ID}`;
}

/** The branch's public domain name, e.g. `user-multi-env.dlp-access-dev.dlp.cloud.lib.vt.edu`. */
export function webDomainName(slug: string): string {
  return `${slug}.${APP_DOMAIN}`;
}
