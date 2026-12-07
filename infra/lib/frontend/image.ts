import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { awsJson, CommandError, CommandRunner } from "../command-runner";
import { FRONTEND_REPOSITORY, IMAGE_PLATFORM } from "../config/web";

/** The commit's container image in the account's repository. */
export interface FrontendImage {
  /** The full SHA of the commit the image is built from, and its tag. */
  readonly commit: string;
  /** `<registry>/<repository>:<commit>`. */
  readonly uri: string;
  /** Whether the repository already has the tag, so the build is skipped. */
  readonly exists: boolean;
}

const SHARED_STACK_HINT =
  "Deploy the account's shared stack first, from infra/: " +
  "npm run deploy -- -c shared=true -c aws-account-id=$ACCOUNT";

/**
 * Checks, changing nothing, that the commit's image can be deployed: Docker
 * is installed and its daemon is running, and the account's repository
 * exists. Returns the image, and whether the repository already has it.
 */
export function planImage(commit: string, run: CommandRunner): FrontendImage {
  checkGit(run);
  checkDocker(run);
  const repositoryUri = findRepository(run);
  return {
    commit,
    uri: `${repositoryUri}:${commit}`,
    exists: tagExists(commit, run),
  };
}

/** The oldest git whose `git archive` has `--add-file`, used for the bundle. */
const MIN_GIT = [2, 35];

function checkGit(run: CommandRunner): void {
  const output = run("git", ["--version"]).trim();
  const [major, minor] = (/(\d+)\.(\d+)/.exec(output) ?? [])
    .slice(1)
    .map(Number);
  if (
    major === undefined ||
    major < MIN_GIT[0] ||
    (major === MIN_GIT[0] && minor < MIN_GIT[1])
  ) {
    throw new Error(
      `frontend:deploy needs git ${MIN_GIT.join(".")} or later to bundle the app, but this is ${JSON.stringify(output)}: upgrade git and deploy again.`,
    );
  }
}

function checkDocker(run: CommandRunner): void {
  try {
    run("docker", ["info", "--format", "{{.ServerVersion}}"]);
  } catch (error) {
    if (error instanceof CommandError) {
      throw new Error(
        `Docker isn't running: start it (e.g. open Docker Desktop) and deploy again.\n${error.message}`,
      );
    }
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      throw new Error(
        "Docker isn't installed: frontend:deploy builds the app's image with it. " +
          "Install Docker (https://docs.docker.com/get-docker/), start it, and deploy again.",
      );
    }
    throw error;
  }
}

/** The repository's URI, refusing an account without it. */
function findRepository(run: CommandRunner): string {
  try {
    return awsJson(run, [
      "ecr",
      "describe-repositories",
      "--repository-names",
      FRONTEND_REPOSITORY,
    ]).repositories[0].repositoryUri as string;
  } catch (error) {
    if (
      error instanceof CommandError &&
      error.message.includes("RepositoryNotFoundException")
    ) {
      throw new Error(
        `The account has no ${FRONTEND_REPOSITORY} ECR repository for the frontends' images. ${SHARED_STACK_HINT}`,
      );
    }
    throw error;
  }
}

function tagExists(tag: string, run: CommandRunner): boolean {
  try {
    awsJson(run, [
      "ecr",
      "describe-images",
      "--repository-name",
      FRONTEND_REPOSITORY,
      "--image-ids",
      `imageTag=${tag}`,
    ]);
    return true;
  } catch (error) {
    if (
      error instanceof CommandError &&
      error.message.includes("ImageNotFoundException")
    ) {
      return false;
    }
    throw error;
  }
}

/**
 * Builds the image from the commit and pushes it, unless the repository
 * already has it: tags are immutable, so the push would fail.
 */
export function ensureImage(
  image: FrontendImage,
  run: CommandRunner,
  log: (text: string) => void,
): void {
  if (image.exists) {
    log(`Reusing the image ${image.uri}.`);
    return;
  }
  log(`Building ${image.uri} for ${IMAGE_PLATFORM}...`);
  withWorkDir((workDir) => {
    const context = path.join(workDir, "source");
    extractCommit(image.commit, context, workDir, run);
    // No attestations: with them, buildx makes an index of the image and an
    // attestation manifest, and docker push puts each under the tag. The tag
    // is immutable, so the attestation took it and the app's manifest was
    // refused, leaving a tag Beanstalk can't pull.
    run(
      "docker",
      [
        "build",
        "--platform",
        IMAGE_PLATFORM,
        "--provenance=false",
        "--sbom=false",
        "--tag",
        image.uri,
        context,
      ],
      { stream: true },
    );
  });
  const registry = image.uri.slice(0, image.uri.indexOf("/"));
  run("docker", ["login", "--username", "AWS", "--password-stdin", registry], {
    input: run("aws", ["ecr", "get-login-password"]),
  });
  log(`Pushing ${image.uri}...`);
  try {
    run("docker", ["push", image.uri], { stream: true });
  } catch (error) {
    // Another deploy of the same commit may have pushed the tag since it
    // was checked, and the tag is immutable: its image is the same build.
    if (error instanceof CommandError && tagExists(image.commit, run)) {
      log(`${image.uri} was pushed meanwhile by another deploy; using it.`);
      return;
    }
    throw error;
  }
}

/**
 * Writes the commit's files to `dir`, a new directory, as `git archive`
 * ships them: the paths marked export-ignore are left out, and so is
 * anything uncommitted. `workDir` holds the archive meanwhile.
 */
export function extractCommit(
  commit: string,
  dir: string,
  workDir: string,
  run: CommandRunner,
): void {
  const archive = path.join(workDir, "source.tar");
  run("git", ["archive", "--format=tar", `--output=${archive}`, commit]);
  fs.mkdirSync(dir);
  run("tar", ["-xf", archive, "-C", dir]);
  fs.rmSync(archive, { force: true });
}

/** Runs `fn` with a new temporary directory, deleted afterwards. */
export function withWorkDir<T>(fn: (workDir: string) => T): T {
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), "dlpnext-deploy-"));
  try {
    return fn(workDir);
  } finally {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
}
