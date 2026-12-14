import { App } from "aws-cdk-lib";
import { ApiStack } from "./stacks/api-stack";
import { AuthStack } from "./stacks/auth-stack";
import { DataStack } from "./stacks/data-stack";
import { SharedStack } from "./stacks/shared-stack";
import { EnvironmentConfig, resolveEnvironment } from "./config/environments";
import { FRONTEND_REGION } from "./config/web";

export interface AppOptions {
  /**
   * Deploy the account's shared stack, `DlpAccessNext-Shared`, instead of a
   * backend. It needs only the account; backend options are refused.
   */
  readonly shared?: boolean;
  readonly backendEnv?: string;
  readonly awsAccountId?: string;
  /**
   * Production sizing for the backend: three OpenSearch nodes across three
   * AZs instead of one. Defaults to false. Frontends size themselves with
   * `frontend:deploy --production`.
   */
  readonly production?: boolean;
  readonly userPoolId?: string;
  /**
   * Name of the federated identity provider in the Cognito user pool that users sign
   * in through, eg: `VT-SSO-OIDC`.
   */
  readonly identityProvider?: string;
  /**
   * Options that once deployed a frontend from the CDK app. Read only so
   * `planApp` can point anyone passing them at `frontend:deploy`.
   */
  readonly frontendBranch?: string;
  readonly backend?: string;
  readonly certificate?: string;
}

/** The validated options, with defaults applied, and the stacks they produce. */
export interface AppPlan {
  readonly kind: "backend";
  readonly config: EnvironmentConfig;
  /** The environment's region, where its stacks go. */
  readonly region: string;
  /** The Data, Api and Auth stacks, in deploy order. */
  readonly stackNames: readonly string[];
  readonly awsAccountId: string;
  readonly production: boolean;
  readonly userPoolId: string;
  readonly identityProvider?: string;
  readonly dataStackName: string;
  readonly apiStackName: string;
  readonly authStackName: string;
}

/** The account's shared stack, deployed with `-c shared=true`. */
export interface SharedPlan {
  readonly kind: "shared";
  readonly awsAccountId: string;
  readonly region: string;
  readonly stackName: string;
  /** Just the shared stack. */
  readonly stackNames: readonly string[];
}

/** What one `npm run deploy` deploys: a backend or the shared stack. */
export type DeployPlan = AppPlan | SharedPlan;

/** The stacks in the app: a backend's three, or the shared stack alone. */
export interface AppStacks {
  readonly data?: DataStack;
  readonly api?: ApiStack;
  readonly auth?: AuthStack;
  readonly shared?: SharedStack;
}

/** The account-level stack, outside every backend so destroying one leaves it. */
export const SHARED_STACK_NAME = "DlpAccessNext-Shared";

// Options for a backend, refused with -c shared=true.
const BACKEND_OPTIONS = [
  ["backendEnv", "backend-env"],
  ["userPoolId", "user-pool-id"],
  ["identityProvider", "identity-provider"],
  ["production", "production"],
] as const;

// Frontends deploy with `npm run frontend:deploy`, not the CDK app.
const FRONTEND_OPTIONS = [
  ["frontendBranch", "frontend-branch"],
  ["backend", "backend"],
  ["certificate", "certificate"],
] as const;
const ACCOUNT_PATTERN = /^\d{12}$/;
// <region>_<id>, e.g. us-east-1_AbCd12345
const USER_POOL_ID_PATTERN = /^([a-z0-9-]+)_[0-9a-zA-Z]+$/;
// Cognito provider names are at most 32 characters, without spaces or underscores.
const IDENTITY_PROVIDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9.-]{0,31}$/;

/**
 * Reads a boolean context value. `-c name=true` arrives as the string
 * "true", while cdk.json can hold a real boolean, so both are accepted.
 */
export function booleanContext(
  name: string,
  value: unknown,
): boolean | undefined {
  if (value === undefined || value === true || value === false) {
    return value;
  }
  if (value === "true" || value === "false") {
    return value === "true";
  }
  throw new Error(`Invalid ${name} "${value}": use true or false`);
}

/** Reads the options from CDK context, given a lookup such as `tryGetContext`. */
export function optionsFromContext(
  context: (key: string) => unknown,
): AppOptions {
  const str = (key: string) => {
    const value = context(key);
    return value === undefined ? undefined : String(value);
  };
  return {
    shared: booleanContext("shared", context("shared")),
    backendEnv: str("backend-env"),
    awsAccountId: str("aws-account-id"),
    production: booleanContext("production", context("production")),
    frontendBranch: str("frontend-branch"),
    backend: str("backend"),
    userPoolId: str("user-pool-id"),
    identityProvider: str("identity-provider"),
    certificate: str("certificate"),
  };
}

/** Plans the shared stack with `-c shared=true`, and a backend otherwise. */
export function planDeploy(options: AppOptions): DeployPlan {
  return options.shared ? planShared(options) : planApp(options);
}

/** Validates the options for the account's shared stack. */
export function planShared(options: AppOptions): SharedPlan {
  refuseFrontendOptions(options);
  refuseOptions(
    options,
    BACKEND_OPTIONS,
    (option) =>
      `-c ${option} is for a backend: -c shared=true deploys only the account's shared stack. ` +
      "Deploy the shared stack and a backend separately",
  );
  return {
    kind: "shared",
    awsAccountId: checkedAccount(options.awsAccountId),
    region: FRONTEND_REGION,
    stackName: SHARED_STACK_NAME,
    stackNames: [SHARED_STACK_NAME],
  };
}

function refuseFrontendOptions(options: AppOptions): void {
  refuseOptions(
    options,
    FRONTEND_OPTIONS,
    (option) =>
      `-c ${option} is no longer supported: the CDK app deploys only backends. ` +
      "Deploy a frontend with npm run frontend:deploy -- --backend-env <env> --branch <branch>",
  );
}

/** Throws `message(option)` for the first of `fields` that is set. */
function refuseOptions(
  options: AppOptions,
  fields: readonly (readonly [keyof AppOptions, string])[],
  message: (option: string) => string,
): void {
  for (const [field, option] of fields) {
    if (options[field] !== undefined) {
      throw new Error(message(option));
    }
  }
}

function checkedAccount(awsAccountId: string | undefined): string {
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
  return awsAccountId;
}

/** Validates the options and names the environment's Data, Api and Auth stacks. */
export function planApp(options: AppOptions): AppPlan {
  if (options.shared) {
    throw new Error(
      "-c shared=true deploys the shared stack, not a backend: plan it with planShared, or drop -c shared=true",
    );
  }
  refuseFrontendOptions(options);
  const production = options.production ?? false;
  const config = resolveEnvironment(options.backendEnv, production);
  const awsAccountId = checkedAccount(options.awsAccountId);
  if (
    options.identityProvider !== undefined &&
    !IDENTITY_PROVIDER_PATTERN.test(options.identityProvider)
  ) {
    throw new Error(
      `Invalid identity-provider "${options.identityProvider}": use the name of an identity provider on the user pool, such as VT-SSO-OIDC`,
    );
  }
  if (options.userPoolId === undefined) {
    throw new Error(
      "Missing CDK context: pass -c user-pool-id=<user pool ID>, the existing Cognito user pool for the environment's users",
    );
  }
  const region = USER_POOL_ID_PATTERN.exec(options.userPoolId)?.[1];
  if (region === undefined) {
    throw new Error(
      `Invalid user-pool-id "${options.userPoolId}": use a Cognito user pool ID, such as us-east-1_AbCd12345`,
    );
  }
  if (region !== config.region) {
    throw new Error(
      `Invalid user-pool-id "${options.userPoolId}": the pool must be in ${config.region}, the environment's region`,
    );
  }
  const prefix = `DlpAccessNext-${config.name}`;
  const dataStackName = `${prefix}-Data`;
  const apiStackName = `${prefix}-Api`;
  const authStackName = `${prefix}-Auth`;
  return {
    kind: "backend",
    config,
    region: config.region,
    stackNames: [dataStackName, apiStackName, authStackName],
    awsAccountId,
    production,
    userPoolId: options.userPoolId,
    identityProvider: options.identityProvider,
    dataStackName,
    apiStackName,
    authStackName,
  };
}

/**
 * Adds the stacks that `planDeploy` works out to the app: the shared stack
 * alone, or a backend's three.
 */
export function buildApp(app: App, options: AppOptions): AppStacks {
  const plan = planDeploy(options);
  if (plan.kind === "shared") {
    const shared = new SharedStack(app, plan.stackName, {
      env: { account: plan.awsAccountId, region: plan.region },
    });
    return { shared };
  }
  const { config } = plan;
  const env = { account: plan.awsAccountId, region: config.region };
  const data = new DataStack(app, plan.dataStackName, { env, config });
  const api = new ApiStack(app, plan.apiStackName, {
    env,
    config,
    tables: data.tables,
    searchDomain: data.searchDomain,
  });
  const auth = new AuthStack(app, plan.authStackName, {
    env,
    config,
    userPoolId: plan.userPoolId,
    identityProvider: plan.identityProvider,
  });
  return { data, api, auth };
}
