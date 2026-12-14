import { awsJson, CommandError, CommandRunner } from "../command-runner";
import {
  APP_SETTINGS_KEYS,
  APP_SETTINGS_SECRET,
  HOSTED_ZONE,
  latestSolutionStack,
} from "../config/web";
import { FrontendPlan } from "./frontend";

/** The value of an SSM parameter, e.g. one the backend publishes. */
export function readParameter(run: CommandRunner, name: string): string {
  return awsJson(run, ["ssm", "get-parameter", "--name", name]).Parameter
    .Value as string;
}

/**
 * The values of several SSM parameters, in the order of `names`, from one
 * `get-parameters` call (at most 10 names). Throws naming every missing one.
 */
export function readParameters(
  run: CommandRunner,
  names: readonly string[],
  missingHint: string,
): string[] {
  const result = awsJson(run, ["ssm", "get-parameters", "--names", ...names]);
  const values = new Map(
    (result.Parameters as { Name: string; Value: string }[]).map(
      ({ Name, Value }) => [Name, Value],
    ),
  );
  const missing = names.filter((name) => !values.has(name));
  if (missing.length > 0) {
    throw new Error(
      `SSM parameter${missing.length > 1 ? "s" : ""} not found: ${missing.join(", ")}. ${missingHint}`,
    );
  }
  return names.map((name) => values.get(name)!);
}

/** The solution stack new frontends are created on: the platform branch's newest. */
export function findSolutionStack(run: CommandRunner): string {
  return latestSolutionStack(
    awsJson(run, ["elasticbeanstalk", "list-available-solution-stacks"])
      .SolutionStacks as string[],
  );
}

/** The ID of the public hosted zone the branch's record goes in. */
export function findHostedZone(run: CommandRunner): string {
  const zones = (
    awsJson(run, [
      "route53",
      "list-hosted-zones-by-name",
      "--dns-name",
      HOSTED_ZONE,
    ]).HostedZones as {
      Id: string;
      Name: string;
      Config?: { PrivateZone?: boolean };
    }[]
  ).filter(
    ({ Name, Config }) => Name === `${HOSTED_ZONE}.` && !Config?.PrivateZone,
  );
  if (zones.length !== 1) {
    throw new Error(
      `Expected one public hosted zone named ${HOSTED_ZONE}, found ${zones.length}`,
    );
  }
  return zones[0].Id.replace(/^\/hostedzone\//, "");
}

/** Where the plan's secret is: absent, live, or scheduled for deletion. */
export type SecretState = "absent" | "live" | "deleting";

/**
 * Finds the plan's secret, including one scheduled for deletion: it still
 * holds the name, so a new secret can't take it until it is gone.
 */
export function findSecret(
  plan: FrontendPlan,
  run: CommandRunner,
): SecretState {
  // The name filter matches prefixes, so the exact name is checked here.
  const secret = (
    awsJson(run, [
      "secretsmanager",
      "list-secrets",
      "--include-planned-deletion",
      "--filters",
      `Key=name,Values=${plan.secretName}`,
    ]).SecretList as { Name: string; DeletedDate?: string }[]
  ).find(({ Name }) => Name === plan.secretName);
  if (!secret) {
    return "absent";
  }
  return secret.DeletedDate === undefined ? "live" : "deleting";
}

/**
 * The ARN of the account's app-settings secret, once it is checked to be a
 * JSON object with every one of `APP_SETTINGS_KEYS`. Its values are read only
 * to check the keys, and never shown, even in an error.
 */
export function findAppSettings(run: CommandRunner): string {
  const create =
    `Create it by hand in this account as a JSON object with the keys ${APP_SETTINGS_KEYS.join(", ")} ` +
    `(see "App settings secret" in docs/deployment.md), then deploy again.`;
  let secret: { ARN: string; SecretString?: string };
  try {
    secret = awsJson(run, [
      "secretsmanager",
      "get-secret-value",
      "--secret-id",
      APP_SETTINGS_SECRET,
    ]);
  } catch (error) {
    if (
      error instanceof CommandError &&
      error.message.includes("ResourceNotFoundException")
    ) {
      throw new Error(
        `The app-settings secret ${APP_SETTINGS_SECRET} doesn't exist. ${create}`,
      );
    }
    throw error;
  }
  let settings: unknown;
  try {
    settings = JSON.parse(secret.SecretString ?? "");
  } catch {
    // JSON.parse's message can quote the value.
    settings = undefined;
  }
  if (
    typeof settings !== "object" ||
    settings === null ||
    Array.isArray(settings)
  ) {
    throw new Error(
      `The app-settings secret ${APP_SETTINGS_SECRET} isn't a JSON object. ${create}`,
    );
  }
  const missing = APP_SETTINGS_KEYS.filter((key) => !(key in settings));
  if (missing.length > 0) {
    throw new Error(
      `The app-settings secret ${APP_SETTINGS_SECRET} has no ${missing.join(", ")} key${missing.length > 1 ? "s" : ""}. ` +
        `Add ${missing.length > 1 ? "them" : "it"} to the secret, then deploy again.`,
    );
  }
  // Beanstalk would pass an empty string, or the JSON of anything else.
  const values = settings as Record<string, unknown>;
  const blank = APP_SETTINGS_KEYS.filter(
    (key) => typeof values[key] !== "string" || values[key] === "",
  );
  if (blank.length > 0) {
    throw new Error(
      `The app-settings secret ${APP_SETTINGS_SECRET} has an empty or non-string value for ${blank.join(", ")}. ` +
        `Set ${blank.length > 1 ? "each" : "it"} to the setting's text, then deploy again.`,
    );
  }
  return secret.ARN;
}
