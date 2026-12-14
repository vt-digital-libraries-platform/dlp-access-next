import { parseArgs } from "util";
import { awsJson, CommandRunner, RunnerOptions } from "../command-runner";
import {
  checkYesInCi,
  isConfirmed,
  isProductionEnv,
  productionWarningFor,
} from "../deployment/deploy-cli";
import {
  DEFAULT_REP_TYPE,
  FRONTEND_REGION,
  onPlatformBranch,
  PLATFORM_BRANCH,
} from "../config/web";
import {
  checkExistingFrontend,
  deployFrontend,
  ExistingSite,
  recreateOnPlatformBranch,
} from "./deploy";
import { destroyFrontend } from "./destroy";
import { planImage } from "./image";
import {
  requireBackend,
  FrontendPlan,
  planFrontend,
  planFrontendNames,
  parseRepType,
} from "./frontend";
import { FrontendStatus, readFrontendStatus, RunningImage } from "./status";

/** Everything the frontend commands do outside the process. Tests replace it. */
export interface FrontendIO {
  /** Makes the runner for a region, the backend's or the frontends', and the chosen profile. */
  readonly runner: (options: RunnerOptions) => CommandRunner;
  /** Asks a question and returns the answer; an empty answer when there is none. */
  readonly ask: (question: string) => Promise<string>;
  readonly log: (text: string) => void;
  /** Highlights a warning, e.g. bold red on a terminal. */
  readonly alert: (text: string) => string;
  /**
   * Records a result for whatever runs the command, e.g. a GitHub Actions
   * step output. `frontend:deploy` sets `app-url` once the frontend is deployed.
   */
  readonly setOutput?: (name: string, value: string) => void;
}

/**
 * `frontend:deploy`: plans the frontend and its image, confirms, and deploys
 * the commit at HEAD, creating the frontend if the branch has none. Returns
 * the exit code.
 */
export async function frontendDeploy(
  argv: readonly string[],
  ci: string | undefined,
  io: FrontendIO,
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "backend-env": { type: "string" },
      branch: { type: "string" },
      production: { type: "boolean" },
      certificate: { type: "string" },
      "rep-type": { type: "string" },
      profile: { type: "string" },
      yes: { type: "boolean", short: "y" },
    },
    strict: true,
    allowPositionals: false,
  });
  const yes = checkYes(values.yes, ci);
  // Refused before any command runs.
  parseRepType(values["rep-type"]);
  const { plan, run } = planWithRunner(values, io);
  if (values.branch !== undefined) {
    checkHeadIsOn(plan.branch, run);
  }

  const { alert } = io;
  const warning = productionWarningFor(
    plan.backendEnv,
    plan.awsAccountId,
    plan.production,
    "--production",
  );
  if (warning) {
    io.log(`${alert(warning)}\n`);
  }
  // Only the commit is deployed, so local edits are left out.
  const commit = run("git", ["rev-parse", "--verify", "HEAD"]).trim();
  const image = planImage(commit, run, values.profile);
  const existing = checkExistingFrontend(plan, run);
  io.log(
    `About to deploy a frontend:\n\n${describeFrontendPlan(plan, existing)}\n`,
  );
  io.log(`App source: commit ${commit}`);
  io.log(
    `Image: ${image.uri} (${image.exists ? "already in the repository: reused, not rebuilt" : "built from the commit and pushed"})\n`,
  );
  const changes = run("git", ["status", "--porcelain"])
    .split("\n")
    .filter(Boolean);
  if (changes.length > 0) {
    io.log(
      `${alert("Uncommitted changes are not deployed:")}\n${changes.map((line) => `  ${line}`).join("\n")}\n`,
    );
  }

  const question = warning
    ? alert('Deploy to PRODUCTION? Type "yes" or "y" to continue: ')
    : 'Deploy? Type "yes" or "y" to continue: ';
  if (!(await confirm(io, yes, question))) {
    io.log("Not deployed.");
    return 1;
  }

  deployFrontend(plan, image, run, io.log);
  io.setOutput?.("app-url", plan.appUrl);
  return 0;
}

/**
 * `frontend:destroy`: confirms, then removes everything the branch's frontend
 * owns, skipping what is already gone. Returns the exit code.
 */
export async function frontendDestroy(
  argv: readonly string[],
  ci: string | undefined,
  io: FrontendIO,
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      "backend-env": { type: "string" },
      branch: { type: "string" },
      profile: { type: "string" },
      yes: { type: "boolean", short: "y" },
    },
    strict: true,
    allowPositionals: false,
  });
  const yes = checkYes(values.yes, ci);
  const { plan, run } = planWithRunner(values, io);

  io.log(
    `About to destroy a frontend, and everything it owns that is left:\n\n${describeFrontendDestroy(plan)}\n`,
  );
  const question = isProductionEnv(plan.backendEnv)
    ? io.alert(
        'Destroy this frontend of the PRODUCTION backend? Type "yes" or "y" to continue: ',
      )
    : 'Destroy? Type "yes" or "y" to continue: ';
  if (!(await confirm(io, yes, question))) {
    io.log("Not destroyed.");
    return 1;
  }

  destroyFrontend(plan, run, io.log);
  return 0;
}

/**
 * `frontend:status`: prints how to reach the branch's frontend, what it runs
 * (image, commit, platform and site), and what a local run needs to sign in
 * with its Cognito client: never the client secret's value. Warns about a
 * frontend on another platform, which a redeploy refuses. Returns the exit
 * code, 1 when the branch has no frontend.
 */
export async function frontendStatus(
  argv: readonly string[],
  io: FrontendIO,
): Promise<number> {
  const { values } = parseArgs({
    args: [...argv],
    options: {
      branch: { type: "string" },
      profile: { type: "string" },
    },
    strict: true,
    allowPositionals: false,
  });
  const run = io.runner({ region: FRONTEND_REGION, profile: values.profile });
  const names = planFrontendNames(values.branch ?? currentBranch(run));
  const status = readFrontendStatus(names, run);
  if (!status) {
    io.log(
      `The frontend for branch ${JSON.stringify(names.branch)} is not deployed: ${names.environmentName} isn't running.\n` +
        `Create one with: npm run frontend:deploy -- --backend-env <env> --branch ${names.branch}`,
    );
    return 1;
  }
  if (status.branch !== names.branch) {
    io.log(
      io.alert(
        `${names.environmentName} is the frontend for branch ${JSON.stringify(status.branch)}, not ${JSON.stringify(names.branch)}: ` +
          `the two branch names share the slug ${names.slug}.`,
      ) + "\n",
    );
  }
  if (status.platform !== undefined && !onPlatformBranch(status.platform)) {
    io.log(
      io.alert(
        `${names.environmentName} runs on "${status.platform}", not ${PLATFORM_BRANCH.runtime} on ${PLATFORM_BRANCH.os}, ` +
          `so frontend:deploy refuses to redeploy it.\n` +
          recreateOnPlatformBranch(status, status.backendEnv),
      ) + "\n",
    );
  }
  const unset = "(not set)";
  io.log(
    formatRows([
      ["Branch", status.branch],
      ["App URL", status.appUrl],
      ["Endpoint", status.endpoint],
      ["State", `${status.status} (health ${status.health})`],
      ["Version", status.versionLabel ?? "none"],
      ["Image", describeImage(status.image)],
      ["Commit", describeCommit(status.image)],
      ["Platform", status.platform ?? "unknown"],
      ["Site (REP_TYPE)", describeRunningSite(status)],
      ["Backend env", status.backendEnv ?? "(no tag)"],
      ["Cognito issuer", status.cognitoIssuer ?? unset],
      ["Client ID", status.cognitoClientId ?? unset],
      ["Identity provider", status.cognitoIdentityProvider ?? unset],
      ["Client secret", status.secretName],
    ]) +
      `\n\nThe client secret's value is in Secrets Manager: ` +
      `aws secretsmanager get-secret-value --secret-id ${status.secretName}`,
  );
  return 0;
}

/** The image a frontend runs, or why there is none to show. */
function describeImage(image: RunningImage): string {
  switch (image.state) {
    case "image":
      return image.uri;
    case "none":
      return "none: no version is running";
    case "unlisted":
      return `unknown: the application has no version ${image.versionLabel}`;
    case "not-image":
      return `none: ${image.versionLabel} is not a container image`;
    case "unreadable":
      return `unknown: couldn't read version ${image.versionLabel}: ${image.reason}`;
  }
}

/** The commit whose image a frontend runs: none when it runs no image. */
function describeCommit(image: RunningImage): string {
  switch (image.state) {
    case "image":
      return image.commit;
    case "none":
    case "not-image":
      return "none";
    case "unlisted":
    case "unreadable":
      return "unknown";
  }
}

/**
 * The site a frontend serves: its REP_TYPE, read as the app reads it, noting
 * a dlpnext:rep-type tag that says otherwise.
 */
function describeRunningSite(
  status: Pick<FrontendStatus, "repType" | "repTypeTag">,
): string {
  // The app falls back to its default when REP_TYPE is unset or empty.
  const serving = status.repType ? status.repType.toLowerCase() : undefined;
  const site = serving ?? DEFAULT_REP_TYPE;
  const notes: string[] = [];
  if (serving === undefined) {
    notes.push(
      `REP_TYPE is ${status.repType === undefined ? "unset" : "empty"}, so the app uses its default`,
    );
  }
  if (status.repTypeTag !== undefined && status.repTypeTag !== site) {
    notes.push(
      `its dlpnext:rep-type tag says ${JSON.stringify(status.repTypeTag)}`,
    );
  }
  return notes.length > 0 ? `${site} (${notes.join("; ")})` : site;
}

/** Whether `--yes` was passed, refusing it outside CI. */
function checkYes(yes: boolean | undefined, ci: string | undefined): boolean {
  if (yes) {
    checkYesInCi(ci);
  }
  return yes ?? false;
}

/**
 * The frontend plan for the parsed arguments, and the runner for its
 * backend's region and the chosen profile.
 */
function planWithRunner(
  values: {
    readonly "backend-env"?: string;
    readonly branch?: string;
    readonly production?: boolean;
    readonly certificate?: string;
    readonly "rep-type"?: string;
    readonly profile?: string;
  },
  io: FrontendIO,
): { plan: FrontendPlan; run: CommandRunner } {
  const backend = requireBackend(values["backend-env"], values.production);
  const run = io.runner({ region: backend.region, profile: values.profile });
  const plan = planFrontend({
    backend,
    branch: values.branch ?? currentBranch(run),
    production: values.production,
    certificate: values.certificate,
    repType: values["rep-type"],
    awsAccountId: awsJson(run, ["sts", "get-caller-identity"])
      .Account as string,
  });
  return { plan, run };
}

/** True when `--yes` (already checked to be in CI) or the answer confirms. */
async function confirm(
  io: FrontendIO,
  yes: boolean,
  question: string,
): Promise<boolean> {
  if (yes) {
    io.log("Confirmed by --yes (CI).");
    return true;
  }
  return isConfirmed(await io.ask(question));
}

/** The git branch checked out, refusing a detached HEAD. */
function currentBranch(run: CommandRunner): string {
  const branch = run("git", ["branch", "--show-current"]).trim();
  if (!branch) {
    throw new Error(
      "HEAD is not on a branch: pass --branch <name> for the frontend",
    );
  }
  return branch;
}

/**
 * Refuses to deploy HEAD as `branch` while another branch is checked out:
 * the version label, its description and the environment's branch tag would
 * all name `branch` for a commit that isn't on it. A detached HEAD, as in CI,
 * is what `--branch` is for, so it passes.
 */
function checkHeadIsOn(branch: string, run: CommandRunner): void {
  const checkedOut = run("git", ["branch", "--show-current"]).trim();
  if (checkedOut && checkedOut !== branch) {
    throw new Error(
      `--branch ${JSON.stringify(branch)} doesn't match the checked-out branch ${JSON.stringify(checkedOut)}, ` +
        `whose HEAD is what would be deployed. Check out ${branch} (or detach HEAD at the commit to deploy) and deploy again.`,
    );
  }
}

/**
 * The confirmation text shown before deploying a frontend; `existing` is the
 * site the branch's frontend serves, when it has one.
 */
export function describeFrontendPlan(
  plan: FrontendPlan,
  existing?: ExistingSite,
): string {
  return formatRows([
    ["Branch", plan.branch],
    ["Backend env", plan.backendEnv],
    ["Account", plan.awsAccountId],
    ["Region", plan.region],
    ["Environment", plan.environmentName],
    ["Instance type", `${plan.instanceType} (production: ${plan.production})`],
    ["App URL", plan.appUrl],
    ["Certificate", plan.certificate],
    ["Client secret", plan.secretName],
    ["Site (REP_TYPE)", describeSite(plan, existing)],
  ]);
}

/** The site the deploy leaves the frontend serving. */
function describeSite(plan: FrontendPlan, existing?: ExistingSite): string {
  if (!existing) {
    return plan.repType;
  }
  return existing.tagged
    ? `${existing.repType} (set when the frontend was created: a redeploy keeps it)`
    : `${existing.repType} (no dlpnext:rep-type tag: REP_TYPE is unset, so the app uses ${existing.repType})`;
}

/** The confirmation text shown before destroying a frontend. */
export function describeFrontendDestroy(plan: FrontendPlan): string {
  return formatRows([
    ["Branch", plan.branch],
    ["Backend env", plan.backendEnv],
    ["Account", plan.awsAccountId],
    ["Region", plan.region],
    ["Environment", plan.environmentName],
    ["CNAME", plan.domainName],
    ["Cognito client", plan.environmentName],
    ["Client secret", plan.secretName],
  ]);
}

/** Label-value rows, with the values lined up. */
function formatRows(rows: [string, string][]): string {
  const width = Math.max(...rows.map(([label]) => label.length));
  return rows
    .map(([label, value]) => `  ${label.padEnd(width)}  ${value}`)
    .join("\n");
}
