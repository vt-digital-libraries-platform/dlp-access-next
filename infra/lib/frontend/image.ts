import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { awsJson, CommandError, CommandRunner } from "../command-runner";
import {
  FRONTEND_REGION,
  FRONTEND_REPOSITORY,
  IMAGE_PLATFORM,
} from "../config/web";

/** The commit's container image in the account's repository. */
export interface FrontendImage {
  /** The full SHA of the commit the image is built from, and its tag. */
  readonly commit: string;
  /** `<registry>/<repository>:<commit>`. */
  readonly uri: string;
  /** The AWS profile the deploy runs with, for the commands it suggests. */
  readonly profile?: string;
  /**
   * Whether the repository already has the tag, holding the app's image, so
   * the build is skipped.
   */
  readonly exists: boolean;
}

const SHARED_STACK_HINT =
  "Deploy the account's shared stack first, from infra/: " +
  "npm run deploy -- -c shared=true -c aws-account-id=$ACCOUNT";

/**
 * Checks, changing nothing, that the commit's image can be deployed: Docker
 * is installed and its daemon is running, and the account's repository
 * exists. Returns the image, and whether the repository already has it;
 * refuses a tag that holds something other than the app's image.
 */
export function planImage(
  commit: string,
  run: CommandRunner,
  profile?: string,
): FrontendImage {
  checkGit(run);
  checkDocker(run);
  const repositoryUri = findRepository(run);
  const image = { commit, uri: `${repositoryUri}:${commit}`, profile };
  return { ...image, exists: checkTag(image, run) };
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

/** The refusal of a tag that holds something Beanstalk can't pull. */
class UnusableTagError extends Error {
  constructor(image: Omit<FrontendImage, "exists">, problem: string) {
    const profile = image.profile ? ` --profile ${image.profile}` : "";
    super(
      `The repository's tag for this commit, ${image.uri}, isn't an image Beanstalk can pull: ${problem}. ` +
        "Its tags are immutable, so delete the tag and deploy again to build and push the image:\n" +
        `  aws ecr batch-delete-image --region ${FRONTEND_REGION}${profile} --repository-name ${FRONTEND_REPOSITORY} --image-ids imageTag=${image.commit}`,
    );
  }
}

/**
 * Whether the repository has the commit's tag, refusing with an
 * `UnusableTagError` one that doesn't hold an image Beanstalk can pull: the
 * tag is immutable, so it can't be replaced.
 */
function checkTag(
  image: Omit<FrontendImage, "exists">,
  run: CommandRunner,
): boolean {
  const found = findManifest(`imageTag=${image.commit}`, run);
  if (found === undefined) return false;
  const problem = typeof found === "string" ? found : imageProblem(found, run);
  if (problem) throw new UnusableTagError(image, problem);
  return true;
}

/** The media types of the manifests a tag can hold, all asked for so ECR returns the manifest as stored. */
const MANIFEST_TYPES = [
  "application/vnd.docker.distribution.manifest.v2+json",
  "application/vnd.oci.image.manifest.v1+json",
  "application/vnd.docker.distribution.manifest.list.v2+json",
  "application/vnd.oci.image.index.v1+json",
];

type Manifest = Record<string, unknown>;

/**
 * The manifest of the image `imageId` (`imageTag=...` or `imageDigest=...`)
 * names, as stored; undefined if the repository has no such image; or why
 * ECR won't return it, when it holds a kind of manifest none of
 * MANIFEST_TYPES is.
 */
function findManifest(
  imageId: string,
  run: CommandRunner,
): Manifest | string | undefined {
  const { images, failures } = awsJson(run, [
    "ecr",
    "batch-get-image",
    "--repository-name",
    FRONTEND_REPOSITORY,
    "--image-ids",
    imageId,
    "--accepted-media-types",
    ...MANIFEST_TYPES,
  ]);
  if (images.length > 0) return JSON.parse(images[0].imageManifest);
  const failure = failures[0];
  if (failure?.failureCode === "ImageNotFound") return undefined;
  if (failure?.failureCode === "UnsupportedImageType") {
    return `ECR won't return its manifest as an image's (UnsupportedImageType: ${failure.failureReason})`;
  }
  throw new Error(
    failure
      ? `Couldn't read the image ${imageId} in ${FRONTEND_REPOSITORY}: ${failure.failureCode}: ${failure.failureReason}`
      : `ECR returned neither the image ${imageId} in ${FRONTEND_REPOSITORY} nor why not.`,
  );
}

/** The image configs a container runtime can run. */
const CONFIG_TYPES = [
  "application/vnd.docker.container.image.v1+json",
  "application/vnd.oci.image.config.v1+json",
];

/**
 * The filesystem layers of an image, foreign and nondistributable ones
 * included, as opposed to e.g. an attestation's in-toto statement.
 */
const LAYER_TYPE =
  /^application\/vnd\.(docker\.image\.rootfs\.(foreign\.)?diff|oci\.image\.layer\.(nondistributable\.)?v1)\.tar/;

/**
 * Why the manifest isn't the app's image, or undefined if it is. The build
 * pushes one image's manifest, but Docker's containerd image store may push
 * an index: its linux/amd64 entry, which Docker on the instance pulls, is
 * read and checked instead.
 */
function imageProblem(
  manifest: Manifest,
  run: CommandRunner,
): string | undefined {
  const entries = manifest.manifests as IndexEntry[] | undefined;
  if (!entries) return manifestProblem(manifest);
  const entry = entries.find(
    ({ platform }) =>
      platform?.os === IMAGE_OS && platform.architecture === IMAGE_ARCHITECTURE,
  );
  if (!entry) {
    return `it is an index with no ${IMAGE_PLATFORM} image`;
  }
  const found = findManifest(`imageDigest=${entry.digest}`, run);
  if (found === undefined) {
    return `its ${IMAGE_PLATFORM} entry, ${entry.digest}, isn't in the repository`;
  }
  const problem = typeof found === "string" ? found : manifestProblem(found);
  return problem && `its ${IMAGE_PLATFORM} entry, ${entry.digest}: ${problem}`;
}

interface IndexEntry {
  readonly digest: string;
  readonly platform?: { readonly os?: string; readonly architecture?: string };
}

const [IMAGE_OS, IMAGE_ARCHITECTURE] = IMAGE_PLATFORM.split("/");

/**
 * Why a single manifest isn't an image's, or undefined if it is: its config
 * is a container image's and its layers are filesystem layers.
 */
function manifestProblem(manifest: Manifest): string | undefined {
  const mediaType = manifest.mediaType as string | undefined;
  const config = manifest.config as { mediaType?: string } | undefined;
  const layers = (manifest.layers ?? []) as { mediaType?: string }[];
  if (!config) {
    return `its manifest (${mediaType ?? "no media type"}) isn't an image's`;
  }
  if (!CONFIG_TYPES.includes(config.mediaType ?? "")) {
    return `its config is ${config.mediaType}, not a container image's`;
  }
  const other = layers.find((layer) => !LAYER_TYPE.test(layer.mediaType ?? ""));
  if (other) {
    return `it holds a ${other.mediaType} layer, not the app's filesystem: likely a build attestation`;
  }
  if (layers.length === 0) return "it has no layers";
  return undefined;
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
    // Unless the tag is unusable, a failure to check it is reported as the
    // push's, which is the real one.
    if (!(error instanceof CommandError)) throw error;
    let exists: boolean;
    try {
      exists = checkTag(image, run);
    } catch (checkError) {
      throw checkError instanceof UnusableTagError ? checkError : error;
    }
    if (!exists) throw error;
    log(`${image.uri} was pushed meanwhile by another deploy; using it.`);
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
