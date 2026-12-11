import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { Command, CommandError, RunnerOptions } from "../lib/command-runner";
import {
  ebServiceRoleEnv,
  resolveEnvironment,
} from "../lib/config/environments";
import {
  CALLBACK_PATH,
  FRONTEND_REGION,
  latestSolutionStack,
} from "../lib/config/web";
import {
  checkFrontendRegion,
  planFrontend,
  requireBackend,
} from "../lib/frontend/frontend";
import {
  FrontendIO,
  frontendDeploy,
  frontendDestroy,
  frontendStatus,
} from "../lib/frontend/frontend-cli";
import { committedOptions } from "./committed-options";
import { fakeRunner } from "./fake-runner";

const awsAccountId = "123456789012";

/** The newest of the fake's solution stacks for the pinned platform branch. */
const SOLUTION_STACK = "64bit Amazon Linux 2023 v4.12.3 running Docker";

/** The image manifest `docker build --provenance=false --sbom=false` pushes. */
const APP_MANIFEST = {
  schemaVersion: 2,
  mediaType: "application/vnd.docker.distribution.manifest.v2+json",
  config: {
    mediaType: "application/vnd.docker.container.image.v1+json",
    digest: "sha256:e881",
    size: 8480,
  },
  layers: [
    {
      mediaType: "application/vnd.docker.image.rootfs.diff.tar.gzip",
      digest: "sha256:916b",
      size: 3870084,
    },
  ],
};

/**
 * The attestation manifest buildx pushes beside the app's when provenance
 * is on: it can take the tag, and Beanstalk can't pull it.
 */
const ATTESTATION_MANIFEST = {
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.manifest.v1+json",
  config: {
    mediaType: "application/vnd.oci.image.config.v1+json",
    digest: "sha256:5f1c",
    size: 167,
  },
  layers: [
    {
      mediaType: "application/vnd.in-toto+json",
      digest: "sha256:a8f3",
      size: 1360,
      annotations: {
        "in-toto.io/predicate-type": "https://slsa.dev/provenance/v0.2",
      },
    },
  ],
};

/**
 * An index, as a build pushes with attestations on or with Docker's
 * containerd image store: the app's linux/amd64 image, by its digest in the
 * fake's MANIFESTS, and its attestation.
 */
const IMAGE_INDEX = {
  schemaVersion: 2,
  mediaType: "application/vnd.oci.image.index.v1+json",
  manifests: [
    {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: "sha256:app",
      size: 1234,
      platform: { architecture: "amd64", os: "linux" },
    },
    {
      mediaType: "application/vnd.oci.image.manifest.v1+json",
      digest: "sha256:attestation",
      size: 567,
      annotations: {
        "vnd.docker.reference.digest": "sha256:app",
        "vnd.docker.reference.type": "attestation-manifest",
      },
      platform: { architecture: "unknown", os: "unknown" },
    },
  ],
};

/** The manifests the fake's repository has by digest, an index's entries. */
const MANIFESTS: Record<string, object> = {
  "sha256:app": APP_MANIFEST,
  "sha256:attestation": ATTESTATION_MANIFEST,
};

/** What the fake's list-available-solution-stacks returns. */
const AVAILABLE_STACKS = [
  "64bit Amazon Linux 2023 v4.9.10 running Docker",
  SOLUTION_STACK,
  "64bit Amazon Linux 2023 v4.11.8 running Docker",
  "64bit Amazon Linux 2023 v6.13.0 running Node.js 24",
  "64bit Amazon Linux 2 v4.99.0 running Docker",
  "64bit Amazon Linux 2023 v4.13.0 running ECS",
];

describe("latestSolutionStack", () => {
  test("picks the platform branch's highest version, comparing numerically", () => {
    expect(latestSolutionStack(AVAILABLE_STACKS)).toBe(SOLUTION_STACK);
  });

  test("refuses when the platform branch has no stack, e.g. once it is retired", () => {
    expect(() =>
      latestSolutionStack([
        "64bit Amazon Linux 2023 v6.13.0 running Node.js 24",
        "64bit Amazon Linux 2023 vbeta running Docker",
      ]),
    ).toThrow(
      /no solution stack for Docker on 64bit Amazon Linux 2023.*PLATFORM_BRANCH/,
    );
  });
});

describe("planFrontend", () => {
  // The root app is a separate npm project, so its auth module is read as text.
  test("registers the app's sign-in callback route", () => {
    const repoRoot = path.join(__dirname, "..", "..");
    const auth = fs.readFileSync(
      path.join(repoRoot, "src", "lib", "auth.ts"),
      "utf8",
    );
    expect(auth.match(/export const CALLBACK_PATH = ["'](.*?)["']/)?.[1]).toBe(
      CALLBACK_PATH,
    );
    expect(
      fs.existsSync(
        path.join(
          repoRoot,
          "src",
          "app",
          ...CALLBACK_PATH.split("/"),
          "route.ts",
        ),
      ),
    ).toBe(true);
  });

  test("every backend env is in the region frontend:status looks in", () => {
    for (const env of ["dev", "pre-production", "production", "f-feature"]) {
      expect(resolveEnvironment(env).region).toBe(FRONTEND_REGION);
    }
  });

  test("refuses a backend outside the frontends' region", () => {
    expect(() =>
      checkFrontendRegion({ name: "f-west", region: "us-west-2" }),
    ).toThrow(
      /Backend env "f-west" is in us-west-2, but frontends can only attach to a backend in us-east-1/,
    );
    expect(() =>
      checkFrontendRegion({ name: "dev", region: FRONTEND_REGION }),
    ).not.toThrow();
  });

  test("derives the frontend's names from the backend env and branch", () => {
    const plan = planFrontend({
      backend: requireBackend("dev"),
      branch: "whunter/Multi_Env",
      awsAccountId,
    });
    expect(plan).toMatchObject({
      backendEnv: "dev",
      region: "us-east-1",
      awsAccountId,
      production: false,
      instanceType: "t3.small",
      branch: "whunter/Multi_Env",
      slug: "whunter-multi-env",
      environmentName: "dlpnext-whunter-multi-env",
      domainName: "whunter-multi-env.dlp-access-dev.dlp.cloud.lib.vt.edu",
      appUrl: "https://whunter-multi-env.dlp-access-dev.dlp.cloud.lib.vt.edu",
      certificate:
        "arn:aws:acm:us-east-1:123456789012:certificate/3163b25c-b6f5-4b23-8569-514064db7767",
      secretName: "dlpnext/whunter-multi-env/cognito-client-secret",
    });
  });

  test("--production picks the larger instance type", () => {
    expect(
      planFrontend({
        backend: requireBackend("dev", true),
        branch: "main",
        awsAccountId,
        production: true,
      }),
    ).toMatchObject({ production: true, instanceType: "t3.medium" });
  });

  test("--certificate overrides the default certificate", () => {
    const certificate = `arn:aws:acm:us-east-1:${awsAccountId}:certificate/0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7`;
    expect(
      planFrontend({
        backend: requireBackend("f-search"),
        branch: "main",
        awsAccountId,
        certificate,
      }),
    ).toMatchObject({ backendEnv: "f-search", certificate });
  });

  test.each([
    [undefined, /Missing .*backend-env/],
    ["staging", /Unknown environment "staging"/],
    ["Dev", /Invalid environment name "Dev"/],
  ])("requireBackend rejects %p", (backendEnv, error) => {
    expect(() => requireBackend(backendEnv)).toThrow(error);
  });

  test.each([
    [{ branch: "///" }, /Invalid branch "\/\/\/".*--branch/],
    [{ branch: "a".repeat(33) }, /Invalid branch "a{33}".*1 to 32 characters/],
    [
      { branch: "main\u001b[2K" },
      /Invalid branch "main\\u001b\[2K": a git branch name has no control characters/,
    ],
    [
      { branch: "fix#12" },
      /Invalid branch "fix#12": .*letters, digits, spaces and _ \. : \/ = \+ - @/,
    ],
    [{ certificate: "not-an-arn" }, /Invalid certificate "not-an-arn"/],
    [
      {
        certificate:
          "arn:aws:acm:us-west-2:123456789012:certificate/0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7",
      },
      /must be in account 123456789012 and us-east-1/,
    ],
    [
      {
        certificate:
          "arn:aws:acm:us-east-1:210987654321:certificate/0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7",
      },
      /must be in account 123456789012 and us-east-1/,
    ],
  ])("rejects %p", (override, error) => {
    expect(() =>
      planFrontend({
        backend: requireBackend("dev"),
        branch: "main",
        awsAccountId,
        ...override,
      }),
    ).toThrow(error);
  });
});

describe("frontendDeploy", () => {
  const serviceRoleArn = `arn:aws:iam::${awsAccountId}:role/dlp-access-next-dev-eb-service`;
  const commit = "0123456789abcdef0123456789abcdef01234567";
  const userPoolId = "us-east-1_AbCdEfGhI";
  const secretArn = `arn:aws:secretsmanager:us-east-1:${awsAccountId}:secret:dlpnext/whunter-feature/cognito-client-secret-AbCdEf`;
  const bucket = `elasticbeanstalk-us-east-1-${awsAccountId}`;
  const updatedAt = "2026-12-07T12:00:00.000Z";
  const environmentArn = `arn:aws:elasticbeanstalk:us-east-1:${awsAccountId}:environment/dlpnext/dlpnext-whunter-feature`;
  const registry = `${awsAccountId}.dkr.ecr.us-east-1.amazonaws.com`;
  const imageUri = `${registry}/dlpnext:${commit}`;
  const loginPassword = "ecr-login-password";
  const appSettingsArn = `arn:aws:secretsmanager:us-east-1:${awsAccountId}:secret:dlpnext/app-settings-XyZ123`;
  /**
   * The account's app-settings secret, with fake values: its three keys, plus
   * the two legacy keys the app no longer reads, which stay in the real secret
   * until they're removed by hand.
   */
  const APP_SETTINGS = {
    AWS_APPSYNC_GRAPHQL_ENDPOINT: "https://legacy.example/graphql",
    AWS_APPSYNC_API_KEY: "da2-legacy-api-key",
    RIGHTS_APPSYNC_GRAPHQL_ENDPOINT: "https://rights.example/graphql",
    RIGHTS_APPSYNC_API_KEY: "da2-rights-api-key",
    FEEDBACK_API_ENDPOINT: "https://feedback.example",
  };

  /** The value after `flag` in `args`. */
  const flagValue = (args: readonly string[], name: string) =>
    args[args.indexOf(name) + 1];

  /**
   * Fakes the AWS, git and Docker state, and changes it as commands create
   * things. `appExists` says whether dlpnext exists yet, and `hasPolicy`
   * whether it has its version lifecycle policy.
   */
  function setup({
    appExists = false,
    hasPolicy = true,
    policyRole = serviceRoleArn,
    otherParameters = {} as Record<string, string>,
    missingParameters = [] as string[],
    answer = "yes",
    branch = "whunter/feature",
    status = "",
    clients = [] as { ClientId: string; ClientName: string }[],
    secretExists = false,
    secretDeleting = false,
    versionExists = false,
    legacyVersion = false,
    environmentExists = false,
    environmentStatus = "Ready",
    launchingWaits = 0,
    health = "Green",
    previouslyTerminated = false,
    updateFails = false,
    updateErrors = [] as string[],
    docker = "running" as "running" | "stopped" | "missing",
    repositoryExists = true,
    imageExists = false,
    platform = SOLUTION_STACK,
    gitVersion = "git version 2.54.0 (Apple Git-157)",
    pushedMeanwhile = false,
    pushFails = false,
    manifest = APP_MANIFEST as object,
    imageFailure = undefined as string | undefined,
    /** Denies batch-get-image, from the start or only once a push was tried. */
    imageReadDenied = false as boolean | "after-push",
    /** The app-settings secret's string, or null when it doesn't exist. */
    appSettings = JSON.stringify(APP_SETTINGS) as string | null,
    appSettingsDenied = false,
    tags = {
      "dlpnext:branch": "whunter/feature",
      "dlpnext:backend-env": "dev",
    } as Record<string, string>,
  } = {}) {
    let environment: Record<string, string> | undefined = environmentExists
      ? {
          Status: environmentStatus,
          Health: health,
          VersionLabel: "whunter-feature-fedcba9",
          SolutionStackName: platform,
        }
      : undefined;
    let waitsLeft = launchingWaits;
    let pushAttempted = false;
    const secretStrings: string[] = [];
    const parameters: Record<string, string> = {
      ...otherParameters,
      "/dlp-access-next/dev/eb-service-role-arn": serviceRoleArn,
      "/dlp-access-next/dev/graphql-api-url":
        "https://abc.appsync-api.us-east-1.amazonaws.com/graphql",
      "/dlp-access-next/dev/user-pool-id": userPoolId,
      "/dlp-access-next/dev/identity-provider": "VTGateway",
    };
    for (const name of missingParameters) {
      delete parameters[name];
    }
    const json = (value: unknown) => JSON.stringify(value);
    const loginInputs: (string | undefined)[] = [];
    const streamed: string[] = [];
    const run = fakeRunner(({ executable, args }, { input, stream }) => {
      const command = [executable, ...args].join(" ");
      if (stream) streamed.push(command);
      if (command === "git branch --show-current") return `${branch}\n`;
      if (command === "git rev-parse --verify HEAD") return `${commit}\n`;
      if (command === "git status --porcelain") return status;
      if (command === "git --version") return `${gitVersion}\n`;
      if (executable === "git" && args[0] === "archive") return "";
      if (executable === "tar") return "";
      if (executable === "docker") {
        if (docker === "missing") {
          throw Object.assign(new Error("spawnSync docker ENOENT"), {
            code: "ENOENT",
          });
        }
        if (docker === "stopped") {
          throw new CommandError(
            "docker",
            1,
            "Cannot connect to the Docker daemon at unix:///var/run/docker.sock. Is the docker daemon running?",
          );
        }
        switch (args[0]) {
          case "info":
            return "29.0.0\n";
          case "build":
            return "";
          case "login":
            loginInputs.push(input);
            return "Login Succeeded\n";
          case "push":
            pushAttempted = true;
            if (pushFails) {
              throw new CommandError("docker", 1, "denied: not authorized");
            }
            imageExists = true;
            if (pushedMeanwhile) {
              throw new CommandError("docker", 1, "");
            }
            return "";
        }
      }
      if (executable !== "aws") {
        throw new Error(`unexpected command: ${command}`);
      }
      const name = flagValue(args, "--name");
      switch (`${args[0]} ${args[1]}`) {
        case "sts get-caller-identity":
          return json({ Account: awsAccountId });
        case "ecr describe-repositories":
          expect(flagValue(args, "--repository-names")).toBe("dlpnext");
          if (!repositoryExists) {
            throw new CommandError(
              "aws",
              254,
              "An error occurred (RepositoryNotFoundException) when calling the DescribeRepositories operation: The repository with name 'dlpnext' does not exist",
            );
          }
          return json({
            repositories: [
              {
                repositoryName: "dlpnext",
                repositoryUri: `${registry}/dlpnext`,
              },
            ],
          });
        case "ecr batch-get-image": {
          expect(flagValue(args, "--repository-name")).toBe("dlpnext");
          if (
            imageReadDenied === true ||
            (imageReadDenied === "after-push" && pushAttempted)
          ) {
            throw new CommandError(
              "aws",
              254,
              "An error occurred (AccessDeniedException) when calling the BatchGetImage operation",
            );
          }
          const imageId = flagValue(args, "--image-ids");
          const found = imageId.startsWith("imageDigest=")
            ? MANIFESTS[imageId.slice("imageDigest=".length)]
            : (expect(imageId).toBe(`imageTag=${commit}`),
              imageExists ? manifest : undefined);
          const failureCode = !found ? "ImageNotFound" : imageFailure;
          if (failureCode) {
            return json({
              images: [],
              failures: [
                {
                  imageId: { imageTag: commit },
                  failureCode,
                  failureReason: "Requested image not found",
                },
              ],
            });
          }
          return json({
            images: [
              {
                imageId: { imageDigest: "sha256:b2dd", imageTag: commit },
                imageManifest: JSON.stringify(found, null, 2),
                imageManifestMediaType: (found as { mediaType: string })
                  .mediaType,
              },
            ],
            failures: [],
          });
        }
        case "ecr get-login-password":
          return loginPassword;
        case "ssm get-parameter":
          if (!(name in parameters)) {
            throw new CommandError("aws", 254, "ParameterNotFound");
          }
          return json({ Parameter: { Value: parameters[name] } });
        case "ssm get-parameters": {
          const names = args.slice(args.indexOf("--names") + 1);
          return json({
            // The API doesn't promise the order of names.
            Parameters: names
              .filter((n) => n in parameters)
              .map((n) => ({ Name: n, Value: parameters[n] }))
              .reverse(),
            InvalidParameters: names.filter((n) => !(n in parameters)),
          });
        }
        case "elasticbeanstalk describe-applications":
          return json({
            Applications: appExists
              ? [
                  {
                    ApplicationName: "dlpnext",
                    ResourceLifecycleConfig: {
                      ServiceRole: policyRole,
                      VersionLifecycleConfig: {
                        MaxCountRule: {
                          Enabled: hasPolicy,
                          MaxCount: 200,
                          DeleteSourceFromS3: true,
                        },
                      },
                    },
                  },
                ]
              : [],
          });
        case "elasticbeanstalk create-application":
          appExists = true;
          hasPolicy = false;
          return "{}";
        case "elasticbeanstalk update-application-resource-lifecycle":
          return "{}";
        case "cognito-idp list-user-pool-clients":
          return json({
            UserPoolClients: clients.map((client) => ({
              ...client,
              UserPoolId: userPoolId,
            })),
          });
        case "cognito-idp describe-user-pool-client":
          return json({
            UserPoolClient: {
              ClientId: flagValue(args, "--client-id"),
              ClientSecret: "existing-secret",
            },
          });
        case "cognito-idp create-user-pool-client":
          return json({
            UserPoolClient: {
              ClientId: "newclientid",
              ClientSecret: "new-secret",
            },
          });
        case "secretsmanager list-secrets":
          return json({
            SecretList: secretExists
              ? [
                  {
                    ARN: secretArn,
                    Name: "dlpnext/whunter-feature/cognito-client-secret",
                  },
                ]
              : secretDeleting && args.includes("--include-planned-deletion")
                ? [
                    {
                      ARN: secretArn,
                      Name: "dlpnext/whunter-feature/cognito-client-secret",
                      DeletedDate: "2026-11-17T12:00:00Z",
                    },
                  ]
                : [],
          });
        case "secretsmanager get-secret-value":
          expect(flagValue(args, "--secret-id")).toBe("dlpnext/app-settings");
          if (appSettingsDenied) {
            throw new CommandError(
              "aws",
              254,
              "An error occurred (AccessDeniedException) when calling the GetSecretValue operation",
            );
          }
          if (appSettings === null) {
            throw new CommandError(
              "aws",
              254,
              "An error occurred (ResourceNotFoundException) when calling the GetSecretValue operation: Secrets Manager can't find the specified secret.",
            );
          }
          return json({
            ARN: appSettingsArn,
            Name: "dlpnext/app-settings",
            SecretString: appSettings,
          });
        case "secretsmanager create-secret":
        case "secretsmanager put-secret-value": {
          // Read while the command runs: the file is gone afterwards.
          const source = flagValue(args, "--secret-string");
          expect(source).toMatch(/^file:\/\//);
          secretStrings.push(
            fs.readFileSync(source.slice("file://".length), "utf8"),
          );
          return json({ ARN: secretArn });
        }
        case "elasticbeanstalk describe-application-versions":
          return json({
            ApplicationVersions: versionExists
              ? [
                  {
                    VersionLabel: flagValue(args, "--version-labels"),
                    Description: legacyVersion
                      ? `commit ${commit} of whunter/feature`
                      : `Docker image ${commit} of whunter/feature`,
                  },
                ]
              : [],
          });
        case "elasticbeanstalk delete-application-version":
          versionExists = false;
          return "";
        case "elasticbeanstalk list-available-solution-stacks":
          return json({ SolutionStacks: AVAILABLE_STACKS });
        case "elasticbeanstalk create-storage-location":
          return json({ S3Bucket: bucket });
        case "s3 cp":
          return "";
        case "elasticbeanstalk create-application-version":
          return "{}";
        case "elasticbeanstalk describe-environments":
          return json({
            Environments: environment
              ? [
                  {
                    EnvironmentName: "dlpnext-whunter-feature",
                    EnvironmentArn: environmentArn,
                    CNAME:
                      "dlpnext-whunter-feature.us-east-1.elasticbeanstalk.com",
                    ...environment,
                  },
                ]
              : [],
          });
        case "elasticbeanstalk list-tags-for-resource":
          expect(flagValue(args, "--resource-arn")).toBe(environmentArn);
          return json({
            ResourceArn: environmentArn,
            ResourceTags: Object.entries(tags).map(([Key, Value]) => ({
              Key,
              Value,
            })),
          });
        case "elasticbeanstalk create-environment":
          environment = {
            Status: "Launching",
            Health: "Grey",
            SolutionStackName: flagValue(args, "--solution-stack-name"),
          };
          return "{}";
        case "elasticbeanstalk update-environment":
          environment = {
            ...environment!,
            Status: "Updating",
            Health: "Grey",
            ...(updateFails
              ? {}
              : { VersionLabel: flagValue(args, "--version-label") }),
          };
          return json({ Status: "Updating", DateUpdated: updatedAt });
        case "elasticbeanstalk describe-events":
          expect(flagValue(args, "--start-time")).toBe(updatedAt);
          expect(flagValue(args, "--severity")).toBe("ERROR");
          return json({
            Events: updateErrors.map((Message) => ({
              Severity: "ERROR",
              Message,
            })),
          });
        case "elasticbeanstalk wait":
          // A terminated namesake isn't Ready, so the waiter can't succeed
          // unless it leaves deleted environments out.
          if (previouslyTerminated && !args.includes("--no-include-deleted")) {
            throw new CommandError(
              "aws",
              255,
              "Waiter EnvironmentExists failed: Max attempts exceeded",
            );
          }
          if (waitsLeft > 0) {
            waitsLeft--;
            throw new CommandError(
              "aws",
              255,
              "Waiter EnvironmentExists failed: Max attempts exceeded",
            );
          }
          environment = { ...environment, Status: "Ready", Health: health };
          return "";
        case "route53 list-hosted-zones-by-name":
          return json({
            HostedZones: [
              {
                Id: "/hostedzone/ZPRIVATE",
                Name: "dlp.cloud.lib.vt.edu.",
                Config: { PrivateZone: true },
              },
              {
                Id: "/hostedzone/Z0123456789",
                Name: "dlp.cloud.lib.vt.edu.",
                Config: { PrivateZone: false },
              },
              {
                Id: "/hostedzone/ZOTHER",
                Name: "other.lib.vt.edu.",
                Config: { PrivateZone: false },
              },
            ],
          });
        case "route53 change-resource-record-sets":
          return "{}";
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const runnerOptions: RunnerOptions[] = [];
    const questions: string[] = [];
    const output: string[] = [];
    const stepOutputs: Record<string, string> = {};
    const io: { -readonly [K in keyof FrontendIO]: FrontendIO[K] } = {
      alert: (text) => text,
      runner: (options) => {
        runnerOptions.push(options);
        return run;
      },
      ask: async (question) => {
        questions.push(question);
        return answer;
      },
      log: (text) => output.push(text),
      setOutput: (name, value) => {
        stepOutputs[name] = value;
      },
    };
    return {
      run,
      io,
      runnerOptions,
      questions,
      output,
      stepOutputs,
      secretStrings,
      loginInputs,
      streamed,
    };
  }

  /** The commands that change something in AWS, an image push included. */
  const writes = (commands: Command[]) =>
    commands.filter(
      ({ executable, args }) =>
        (executable === "docker" && args[0] === "push") ||
        (executable === "aws" &&
          (args[0] === "s3" ||
            /^(create|update|delete|put|change)-/.test(args[1] ?? ""))),
    );

  /** The commands that build or push the image. */
  const imageCommands = (commands: Command[]) =>
    commands.filter(
      ({ executable, args }) =>
        executable === "tar" ||
        (executable === "docker" && args[0] !== "info") ||
        (executable === "git" &&
          args[0] === "archive" &&
          args[1] === "--format=tar") ||
        (args[0] === "ecr" && args[1] === "get-login-password"),
    );

  /** The commands that set up the shared application. */
  const applicationSetup = (commands: Command[]) =>
    commands.filter(({ args }) =>
      /^(create-application|update-application-resource-lifecycle)$/.test(
        args[1] ?? "",
      ),
    );

  /** The writes after the DNS record, which a redeploy upserts first, after any push. */
  const writesAfterRecord = (commands: Command[]) => {
    const all = writes(commands);
    const record = all.findIndex(
      ({ args }) => args[1] === "change-resource-record-sets",
    );
    expect(all.slice(0, record).map(({ args }) => args[0])).toEqual(
      all.slice(0, record).map(() => "push"),
    );
    return all.slice(record + 1);
  };

  /** The git archive that writes the commit's source bundle. */
  const bundleCommand = {
    executable: "git",
    args: [
      "archive",
      "--format=zip",
      expect.stringMatching(/^--output=.*whunter-feature-0123456\.zip$/),
      expect.stringMatching(/^--add-file=.*\/Dockerrun\.aws\.json$/),
      commit,
      "--",
      ".ebextensions",
      ".platform/nginx",
    ],
  };

  test("never runs the EB CLI: only aws, git, docker and tar", async () => {
    for (const options of [{}, { appExists: true, environmentExists: true }]) {
      const { run, io } = setup(options);

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(
        run.commands.filter(
          ({ executable }) =>
            !["aws", "git", "docker", "tar"].includes(executable),
        ),
      ).toEqual([]);
    }
  });

  test("creates the dlpnext application with the lifecycle policy when it is new", async () => {
    const { run, io, runnerOptions } = setup();

    expect(
      await frontendDeploy(
        ["--backend-env", "dev", "--profile", "dlp"],
        undefined,
        io,
      ),
    ).toBe(0);

    expect(runnerOptions).toEqual([{ region: "us-east-1", profile: "dlp" }]);
    expect(applicationSetup(run.commands)).toEqual([
      {
        executable: "aws",
        args: [
          "elasticbeanstalk",
          "create-application",
          "--application-name",
          "dlpnext",
        ],
      },
      {
        executable: "aws",
        args: [
          "elasticbeanstalk",
          "update-application-resource-lifecycle",
          "--application-name",
          "dlpnext",
          "--resource-lifecycle-config",
          expect.any(String),
        ],
      },
    ]);
    const lifecycle = JSON.parse(applicationSetup(run.commands)[1].args[5]);
    expect(lifecycle).toEqual({
      ServiceRole: serviceRoleArn,
      VersionLifecycleConfig: {
        MaxCountRule: {
          Enabled: true,
          MaxCount: 200,
          DeleteSourceFromS3: true,
        },
      },
    });
  });

  describe("the app-url output, for CI", () => {
    test.each([
      ["a first deploy", {}],
      ["a redeploy", { appExists: true, environmentExists: true }],
    ])(
      "%s reports the branch slug's URL",
      async (_, options) => {
        const { io, stepOutputs } = setup({
          ...options,
          branch: "PR/Fix_Search",
          tags: { "dlpnext:branch": "PR/Fix_Search", "dlpnext:backend-env": "dev" },
        });

        expect(
          await frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).toBe(0);

        expect(stepOutputs).toEqual({
          "app-url": "https://pr-fix-search.dlp-access-dev.dlp.cloud.lib.vt.edu",
        });
      },
    );

    test("isn't reported when the deploy is declined", async () => {
      const { io, stepOutputs } = setup({ answer: "no" });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(1);

      expect(stepOutputs).toEqual({});
    });
  });

  test("an existing application is left alone, with no lifecycle change", async () => {
    const { run, io } = setup({ appExists: true });

    expect(await frontendDeploy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );

    expect(applicationSetup(run.commands)).toEqual([]);
  });

  test("an existing application without the lifecycle policy gets it, e.g. after a failed first run", async () => {
    const { run, io } = setup({ appExists: true, hasPolicy: false });

    expect(await frontendDeploy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );

    expect(applicationSetup(run.commands).map(({ args }) => args[1])).toEqual([
      "update-application-resource-lifecycle",
    ]);
  });

  describe("an existing lifecycle policy on another role", () => {
    const roleOf = (env: string) =>
      `arn:aws:iam::${awsAccountId}:role/dlp-access-next-${env}-eb-service`;
    const lifecycleRoles = (commands: Command[]) =>
      applicationSetup(commands)
        .filter(
          ({ args }) => args[1] === "update-application-resource-lifecycle",
        )
        .map(({ args }) => JSON.parse(args[5]).ServiceRole);

    test("moves to this backend's role when the role's backend is destroyed", async () => {
      const { run, io } = setup({
        appExists: true,
        policyRole: roleOf("f-gone"),
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(run.commands).toContainEqual({
        executable: "aws",
        args: [
          "ssm",
          "get-parameters",
          "--names",
          "/dlp-access-next/f-gone/eb-service-role-arn",
        ],
      });
      expect(lifecycleRoles(run.commands)).toEqual([serviceRoleArn]);
    });

    test("stays on a role whose backend still exists", async () => {
      const { run, io } = setup({
        appExists: true,
        policyRole: roleOf("pre-production"),
        otherParameters: {
          "/dlp-access-next/pre-production/eb-service-role-arn":
            roleOf("pre-production"),
        },
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(lifecycleRoles(run.commands)).toEqual([]);
    });

    test("stays on a role not named for a backend, e.g. one set by hand", async () => {
      const { run, io } = setup({
        appExists: true,
        policyRole: `arn:aws:iam::${awsAccountId}:role/aws-elasticbeanstalk-service-role`,
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(lifecycleRoles(run.commands)).toEqual([]);
      // Only readBackend's read: no lookup of the role's backend.
      expect(
        run.commands.filter(({ args }) => args[1] === "get-parameters"),
      ).toHaveLength(1);
    });
  });

  test.each([
    [
      `arn:aws:iam::123456789012:role/dlp-access-next-f-foo-eb-service`,
      "f-foo",
    ],
    [`arn:aws:iam::123456789012:role/dlp-access-next-dev-eb-service`, "dev"],
    [`arn:aws:iam::123456789012:role/dlp-access-next-dev-eb`, undefined],
    [`arn:aws:iam::123456789012:role/dlp-access-next--eb-service`, undefined],
    [
      `arn:aws:iam::123456789012:role/aws-elasticbeanstalk-service-role`,
      undefined,
    ],
  ])("ebServiceRoleEnv(%p) is %p", (arn, env) => {
    expect(ebServiceRoleEnv(arn)).toBe(env);
  });

  describe("the image", () => {
    test.each([
      [
        "Docker isn't running",
        { docker: "stopped" as const },
        /Docker isn't running: start it.*\nCannot connect to the Docker daemon/s,
      ],
      [
        "Docker isn't installed",
        { docker: "missing" as const },
        /Docker isn't installed.*Install Docker/,
      ],
      [
        "the repository is missing",
        { repositoryExists: false },
        /no dlpnext ECR repository.*npm run deploy -- -c shared=true -c aws-account-id=\$ACCOUNT/,
      ],
    ])(
      "refuses before the prompt, changing nothing, when %s",
      async (_, options, error) => {
        for (const environmentExists of [false, true]) {
          const { run, io, questions } = setup({
            ...options,
            appExists: environmentExists,
            environmentExists,
          });

          await expect(
            frontendDeploy(["--backend-env", "dev"], undefined, io),
          ).rejects.toThrow(error);

          expect(questions).toEqual([]);
          expect(writes(run.commands)).toEqual([]);
          expect(imageCommands(run.commands)).toEqual([]);
        }
      },
    );

    test("is built from the commit's git archive, not the working tree, for linux/amd64, tagged with the full SHA, then pushed", async () => {
      const { run, io, loginInputs, streamed } = setup();

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      const [archive, extract, build, ...rest] = imageCommands(run.commands);
      expect(archive).toEqual({
        executable: "git",
        args: [
          "archive",
          "--format=tar",
          expect.stringMatching(/^--output=.*\/source\.tar$/),
          commit,
        ],
      });
      const tarball = archive.args[2].slice("--output=".length);
      const workDir = path.dirname(tarball);
      // A temporary directory, outside the repository's working tree.
      expect(workDir.startsWith(os.tmpdir())).toBe(true);
      expect(extract).toEqual({
        executable: "tar",
        args: ["-xf", tarball, "-C", path.join(workDir, "source")],
      });
      expect(build).toEqual({
        executable: "docker",
        args: [
          "build",
          "--platform",
          "linux/amd64",
          // Without attestations the image is one manifest, not an index
          // whose manifests are each pushed under the immutable tag: the
          // first wins, and the app's own manifest is refused.
          "--provenance=false",
          "--sbom=false",
          "--tag",
          imageUri,
          path.join(workDir, "source"),
        ],
      });
      expect(rest).toEqual([
        { executable: "aws", args: ["ecr", "get-login-password"] },
        {
          executable: "docker",
          args: ["login", "--username", "AWS", "--password-stdin", registry],
        },
        { executable: "docker", args: ["push", imageUri] },
      ]);
      // The password goes in on stdin, never as an argument.
      expect(loginInputs).toEqual([loginPassword]);
      expect(
        run.commands.filter(({ args }) => args.includes(loginPassword)),
      ).toEqual([]);
      expect(streamed).toEqual([
        ["docker", ...build.args].join(" "),
        `docker push ${imageUri}`,
      ]);
      // The work dir, and the extracted source with it, is removed.
      expect(fs.existsSync(workDir)).toBe(false);
    });

    test("an image already tagged with the commit is reused, not rebuilt", async () => {
      for (const environmentExists of [false, true]) {
        const { run, io, output } = setup({
          imageExists: true,
          appExists: environmentExists,
          environmentExists,
        });

        expect(
          await frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).toBe(0);

        expect(imageCommands(run.commands)).toEqual([]);
        expect(output.join("\n")).toContain(`Reusing the image ${imageUri}.`);
      }
    });

    /** The refusal of an existing tag that isn't the app's image. */
    const unusableTag = (why: RegExp) =>
      new RegExp(
        [
          `The repository's tag for this commit, ${imageUri}, isn't an image Beanstalk can pull`,
          why.source,
          `tags are immutable.*aws ecr batch-delete-image --region us-east-1 --repository-name dlpnext --image-ids imageTag=${commit}`,
        ].join(".*"),
        "s",
      );

    test("refuses before the prompt, changing nothing, to reuse a tag that holds an attestation, not the app's image", async () => {
      const { run, io, questions } = setup({
        imageExists: true,
        manifest: ATTESTATION_MANIFEST,
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(unusableTag(/application\/vnd\.in-toto\+json/));
      expect(questions).toEqual([]);
      expect(writes(run.commands)).toEqual([]);
      expect(imageCommands(run.commands)).toEqual([]);
    });

    test("reuses an index whose linux/amd64 entry is the app's image", async () => {
      const { run, io, output } = setup({
        imageExists: true,
        manifest: IMAGE_INDEX,
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);
      expect(imageCommands(run.commands)).toEqual([]);
      expect(output.join("\n")).toContain(`Reusing the image ${imageUri}.`);
    });

    test.each([
      [
        "has no linux/amd64 image",
        {
          ...IMAGE_INDEX,
          manifests: [
            {
              ...IMAGE_INDEX.manifests[0],
              platform: { architecture: "arm64", os: "linux" },
            },
            IMAGE_INDEX.manifests[1],
          ],
        },
        /no linux\/amd64 image/,
      ],
      [
        "points its linux/amd64 entry at an attestation",
        {
          ...IMAGE_INDEX,
          manifests: [
            { ...IMAGE_INDEX.manifests[0], digest: "sha256:attestation" },
          ],
        },
        /application\/vnd\.in-toto\+json/,
      ],
    ])(
      "refuses before the prompt an index that %s",
      async (_, manifest, why) => {
        const { run, io, questions } = setup({ imageExists: true, manifest });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(unusableTag(why));
        expect(questions).toEqual([]);
        expect(writes(run.commands)).toEqual([]);
      },
    );

    test("refuses, with the command to delete it, a tag whose manifest ECR won't return", async () => {
      const { io } = setup({
        imageExists: true,
        imageFailure: "UnsupportedImageType",
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(unusableTag(/UnsupportedImageType/));
    });

    test("the command to delete an unusable tag uses the deploy's profile", async () => {
      const { io } = setup({
        imageExists: true,
        manifest: ATTESTATION_MANIFEST,
      });

      await expect(
        frontendDeploy(
          ["--backend-env", "dev", "--profile", "dlp"],
          undefined,
          io,
        ),
      ).rejects.toThrow(
        `aws ecr batch-delete-image --region us-east-1 --profile dlp --repository-name dlpnext --image-ids imageTag=${commit}`,
      );
    });

    test.each([
      ["application/vnd.oci.image.layer.v1.tar+gzip"],
      ["application/vnd.oci.image.layer.nondistributable.v1.tar+gzip"],
      ["application/vnd.docker.image.rootfs.foreign.diff.tar.gzip"],
    ])(
      "reuses an OCI image manifest as well as a Docker one (layer: %s)",
      async (layerType) => {
        const { run, io, output } = setup({
          imageExists: true,
          manifest: {
            schemaVersion: 2,
            mediaType: "application/vnd.oci.image.manifest.v1+json",
            config: {
              mediaType: "application/vnd.oci.image.config.v1+json",
              digest: "sha256:e881",
              size: 8480,
            },
            layers: [
              { mediaType: layerType, digest: "sha256:916b", size: 3870084 },
            ],
          },
        });

        expect(
          await frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).toBe(0);
        expect(imageCommands(run.commands)).toEqual([]);
        expect(output.join("\n")).toContain(`Reusing the image ${imageUri}.`);
      },
    );

    test("refuses before the prompt, changing nothing, a git too old to bundle the app", async () => {
      const { run, io, questions } = setup({
        gitVersion: "git version 2.34.1",
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /needs git 2\.35 or later .* "git version 2\.34\.1": upgrade git/,
      );
      expect(questions).toEqual([]);
      expect(writes(run.commands)).toEqual([]);
    });

    test("uses the image another deploy pushed with the same tag meanwhile", async () => {
      const { io, output } = setup({ pushedMeanwhile: true });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(output.join("\n")).toContain(
        `${imageUri} was pushed meanwhile by another deploy; using it.`,
      );
    });

    test("fails with the push's error when the push fails and the repository has no tag", async () => {
      const { io, output } = setup({ pushFails: true });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow("denied: not authorized");
      expect(output.join("\n")).not.toContain("pushed meanwhile");
    });

    test("fails with the push's error, not the tag check's, when the check can't read the tag", async () => {
      const { io } = setup({ pushFails: true, imageReadDenied: "after-push" });
      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow("denied: not authorized");
    });

    test("refuses a refused push's tag that holds an attestation, not the app's image, rather than deploy it", async () => {
      const { run, io, output } = setup({
        pushedMeanwhile: true,
        manifest: ATTESTATION_MANIFEST,
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(unusableTag(/application\/vnd\.in-toto\+json/));
      expect(output.join("\n")).not.toContain("pushed meanwhile");
      expect(
        writes(run.commands).filter(({ executable }) => executable === "aws"),
      ).toEqual([]);
    });

    test.each([
      [false, "built from the commit and pushed"],
      [true, "already in the repository: reused, not rebuilt"],
    ])(
      "the plan shows the image URI and whether it is built (image exists: %p)",
      async (imageExists, how) => {
        const { io, output } = setup({ imageExists, answer: "no" });

        await frontendDeploy(["--backend-env", "dev"], undefined, io);

        expect(output.join("\n")).toContain(`Image: ${imageUri} (${how})`);
      },
    );

    test("is pushed only after the refusals: an environment tagged for another branch builds nothing", async () => {
      const { run, io } = setup({
        appExists: true,
        environmentExists: true,
        tags: { "dlpnext:branch": "other", "dlpnext:backend-env": "dev" },
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(/is the frontend for branch "other"/);
      expect(imageCommands(run.commands)).toEqual([]);
    });
  });

  test("refuses before the prompt, changing nothing, to redeploy a frontend on the Node.js platform, with destroy-and-redeploy guidance", async () => {
    const { run, io, questions } = setup({
      appExists: true,
      environmentExists: true,
      platform: "64bit Amazon Linux 2023 v6.12.3 running Node.js 24",
    });

    await expect(
      frontendDeploy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(
      new RegExp(
        [
          'dlpnext-whunter-feature runs on "64bit Amazon Linux 2023 v6\\.12\\.3 running Node\\.js 24", not Docker on 64bit Amazon Linux 2023',
          "npm run frontend:destroy -- --backend-env dev --branch whunter/feature",
          "npm run frontend:deploy -- --backend-env dev",
          "https://whunter-feature\\.dlp-access-dev\\.dlp\\.cloud\\.lib\\.vt\\.edu, stays the same; its Cognito client ID changes",
        ].join(".*"),
        "s",
      ),
    );
    expect(questions).toEqual([]);
    expect(writes(run.commands)).toEqual([]);
    expect(imageCommands(run.commands)).toEqual([]);
  });

  test("replaces a version with the commit's label left from the Node.js platform, rather than reuse its source bundle", async () => {
    const { run, io, output } = setup({
      appExists: true,
      environmentExists: true,
      versionExists: true,
      legacyVersion: true,
    });

    expect(await frontendDeploy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );

    expect(writesAfterRecord(run.commands).map(({ args }) => args[1])).toEqual([
      "delete-application-version",
      "create-storage-location",
      "cp",
      "create-application-version",
      "update-environment",
    ]);
    expect(run.commands).toContainEqual({
      executable: "aws",
      args: [
        "elasticbeanstalk",
        "delete-application-version",
        "--application-name",
        "dlpnext",
        "--version-label",
        "whunter-feature-0123456",
        "--delete-source-bundle",
      ],
    });
    expect(output.join("\n")).toMatch(
      /Replacing whunter-feature-0123456, a version from the Node\.js platform/,
    );
  });

  describe("a first deploy", () => {
    const appUrl =
      "https://whunter-feature.dlp-access-dev.dlp.cloud.lib.vt.edu";
    const clientSettings = [
      "--user-pool-id",
      userPoolId,
      "--client-name",
      "dlpnext-whunter-feature",
      "--generate-secret",
      "--allowed-o-auth-flows-user-pool-client",
      "--allowed-o-auth-flows",
      "code",
      "--allowed-o-auth-scopes",
      "openid",
      "email",
      "--supported-identity-providers",
      "VTGateway",
      "--callback-urls",
      `${appUrl}/authorize`,
      "http://localhost:3000/authorize",
      "--logout-urls",
      `${appUrl}/`,
      "http://localhost:3000/",
    ];

    /** The option settings `create-environment` was given. */
    /** The JSON value of a `create-environment` flag. */
    const createEnvironmentFlag = (commands: Command[], flag: string) => {
      const create = commands.find(
        ({ args }) => args[1] === "create-environment",
      );
      return JSON.parse(flagValue(create!.args, flag));
    };
    /** The option settings `create-environment` was given. */
    const optionSettings = (commands: Command[]) =>
      createEnvironmentFlag(commands, "--option-settings");
    /** The tags `create-environment` was given. */
    const environmentTags = (commands: Command[]) =>
      createEnvironmentFlag(commands, "--tags");

    test("reads the backend's parameters in one call", async () => {
      const { run, io } = setup();

      await frontendDeploy(["--backend-env", "dev"], undefined, io);

      const reads = run.commands.filter(
        ({ args }) =>
          args[0] === "ssm" &&
          args.includes("/dlp-access-next/dev/user-pool-id"),
      );
      expect(reads).toEqual([
        {
          executable: "aws",
          args: [
            "ssm",
            "get-parameters",
            "--names",
            "/dlp-access-next/dev/graphql-api-url",
            "/dlp-access-next/dev/user-pool-id",
            "/dlp-access-next/dev/identity-provider",
            "/dlp-access-next/dev/eb-service-role-arn",
          ],
        },
      ]);
    });

    test("refuses, changing nothing, a backend whose parameters are missing", async () => {
      const { run, io } = setup({
        missingParameters: [
          "/dlp-access-next/dev/user-pool-id",
          "/dlp-access-next/dev/identity-provider",
        ],
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /SSM parameters not found: \/dlp-access-next\/dev\/user-pool-id, \/dlp-access-next\/dev\/identity-provider\. Is backend env "dev" deployed\?/,
      );
      expect(writes(run.commands)).toEqual([]);
    });

    test("creates the client, the secret, the environment and the DNS record", async () => {
      const { run, io, secretStrings } = setup();

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      const created = writes(run.commands).filter(
        (command) => !applicationSetup([command]).length,
      );
      expect(created).toEqual([
        { executable: "docker", args: ["push", imageUri] },
        {
          executable: "aws",
          args: ["cognito-idp", "create-user-pool-client", ...clientSettings],
        },
        {
          executable: "aws",
          args: [
            "secretsmanager",
            "create-secret",
            "--name",
            "dlpnext/whunter-feature/cognito-client-secret",
            "--description",
            expect.any(String),
            "--secret-string",
            expect.stringMatching(/^file:\/\//),
          ],
        },
        {
          executable: "aws",
          args: ["elasticbeanstalk", "create-storage-location"],
        },
        {
          executable: "aws",
          args: [
            "s3",
            "cp",
            expect.stringMatching(/\.zip$/),
            `s3://${bucket}/dlpnext/whunter-feature-0123456.zip`,
          ],
        },
        {
          executable: "aws",
          args: [
            "elasticbeanstalk",
            "create-application-version",
            "--application-name",
            "dlpnext",
            "--version-label",
            "whunter-feature-0123456",
            "--description",
            expect.stringContaining(commit),
            "--source-bundle",
            `S3Bucket=${bucket},S3Key=dlpnext/whunter-feature-0123456.zip`,
          ],
        },
        {
          executable: "aws",
          args: [
            "elasticbeanstalk",
            "create-environment",
            "--application-name",
            "dlpnext",
            "--environment-name",
            "dlpnext-whunter-feature",
            "--cname-prefix",
            "dlpnext-whunter-feature",
            "--version-label",
            "whunter-feature-0123456",
            "--solution-stack-name",
            SOLUTION_STACK,
            "--tags",
            expect.any(String),
            "--option-settings",
            expect.any(String),
          ],
        },
        {
          executable: "aws",
          args: [
            "route53",
            "change-resource-record-sets",
            "--hosted-zone-id",
            "Z0123456789",
            "--change-batch",
            expect.any(String),
          ],
        },
      ]);
      expect(secretStrings).toEqual(["new-secret"]);

      expect(environmentTags(run.commands)).toEqual([
        { Key: "dlpnext:branch", Value: "whunter/feature" },
        { Key: "dlpnext:backend-env", Value: "dev" },
        { Key: "dlpnext:rep-type", Value: "federated" },
      ]);
      expect(optionSettings(run.commands)).toEqual([
        {
          Namespace: "aws:elasticbeanstalk:environment",
          OptionName: "EnvironmentType",
          Value: "LoadBalanced",
        },
        {
          Namespace: "aws:elasticbeanstalk:environment",
          OptionName: "LoadBalancerType",
          Value: "application",
        },
        {
          Namespace: "aws:elbv2:listener:443",
          OptionName: "SSLCertificateArns",
          Value: `arn:aws:acm:us-east-1:${awsAccountId}:certificate/3163b25c-b6f5-4b23-8569-514064db7767`,
        },
        {
          Namespace: "aws:autoscaling:launchconfiguration",
          OptionName: "IamInstanceProfile",
          Value: "dlp-access-next-dev-eb",
        },
        {
          Namespace: "aws:elasticbeanstalk:environment",
          OptionName: "ServiceRole",
          Value: serviceRoleArn,
        },
        {
          Namespace: "aws:ec2:instances",
          OptionName: "InstanceTypes",
          Value: "t3.small",
        },
        ...Object.entries({
          APPSYNC_API_URL:
            "https://abc.appsync-api.us-east-1.amazonaws.com/graphql",
          AWS_REGION: "us-east-1",
          COGNITO_ISSUER: `https://cognito-idp.us-east-1.amazonaws.com/${userPoolId}`,
          COGNITO_CLIENT_ID: "newclientid",
          COGNITO_IDENTITY_PROVIDER: "VTGateway",
          APP_BASE_URL: appUrl,
          REP_TYPE: "federated",
        }).map(([OptionName, Value]) => ({
          Namespace: "aws:elasticbeanstalk:application:environment",
          OptionName,
          Value,
        })),
        {
          Namespace: "aws:elasticbeanstalk:application:environmentsecrets",
          OptionName: "COGNITO_CLIENT_SECRET",
          Value: secretArn,
        },
        ...[
          "RIGHTS_APPSYNC_GRAPHQL_ENDPOINT",
          "RIGHTS_APPSYNC_API_KEY",
          "FEEDBACK_API_ENDPOINT",
        ].map((key) => ({
          Namespace: "aws:elasticbeanstalk:application:environmentsecrets",
          OptionName: key,
          Value: `${appSettingsArn}:${key}`,
        })),
      ]);
      expect(JSON.parse(flagValue(created[7].args, "--change-batch"))).toEqual({
        Changes: [
          {
            Action: "UPSERT",
            ResourceRecordSet: {
              Name: "whunter-feature.dlp-access-dev.dlp.cloud.lib.vt.edu",
              Type: "CNAME",
              TTL: 300,
              ResourceRecords: [
                {
                  Value:
                    "dlpnext-whunter-feature.us-east-1.elasticbeanstalk.com",
                },
              ],
            },
          },
        ],
      });
    });

    describe("--rep-type", () => {
      const repTypeSetting = (commands: Command[]) =>
        optionSettings(commands).filter(
          ({ OptionName }: { OptionName: string }) => OptionName === "REP_TYPE",
        );

      test("sets the site as REP_TYPE and the dlpnext:rep-type tag, and shows it in the plan before asking", async () => {
        const { run, io, output, questions } = setup();
        io.ask = async (question) => {
          questions.push(question);
          expect(output.join("\n")).toMatch(/Site \(REP_TYPE\)\s+iawa\n/);
          return "yes";
        };

        expect(
          await frontendDeploy(
            ["--backend-env", "dev", "--rep-type", "iawa"],
            undefined,
            io,
          ),
        ).toBe(0);

        expect(questions).toHaveLength(1);
        expect(repTypeSetting(run.commands)).toEqual([
          {
            Namespace: "aws:elasticbeanstalk:application:environment",
            OptionName: "REP_TYPE",
            Value: "iawa",
          },
        ]);
        expect(environmentTags(run.commands)).toContainEqual({
          Key: "dlpnext:rep-type",
          Value: "iawa",
        });
      });

      test("is lowercased, as the app reads it", async () => {
        const { run, io } = setup();

        await frontendDeploy(
          ["--backend-env", "dev", "--rep-type", "IAWA"],
          undefined,
          io,
        );

        expect(repTypeSetting(run.commands)[0].Value).toBe("iawa");
        expect(environmentTags(run.commands)).toContainEqual({
          Key: "dlpnext:rep-type",
          Value: "iawa",
        });
      });

      test.each([
        ["empty", ""],
        ["a space", "iawa site"],
        ["a slash", "iawa/test"],
        ["a character a tag can't hold", "iawa!"],
        ["over 64 characters", "a".repeat(65)],
      ])("refuses one with %s before any command runs", async (_, repType) => {
        const { run, io } = setup();

        await expect(
          frontendDeploy(
            ["--backend-env", "dev", "--rep-type", repType],
            undefined,
            io,
          ),
        ).rejects.toThrow(/Invalid --rep-type/);
        expect(run.commands).toEqual([]);
      });

      test("accepts 64 characters of letters, digits, _ . and -", async () => {
        const repType = `a1_.-${"b".repeat(59)}`;
        const { run, io } = setup();

        expect(
          await frontendDeploy(
            ["--backend-env", "dev", "--rep-type", repType],
            undefined,
            io,
          ),
        ).toBe(0);
        expect(repTypeSetting(run.commands)[0].Value).toBe(repType);
      });
    });

    test("reuses the one client with the frontend's name, with its secret", async () => {
      const { run, io, secretStrings } = setup({
        clients: [
          { ClientId: "otherclient", ClientName: "dlpnext-whunter-other" },
          { ClientId: "existingclient", ClientName: "dlpnext-whunter-feature" },
        ],
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(
        run.commands.filter(({ args }) => args[0] === "cognito-idp"),
      ).toEqual([
        {
          executable: "aws",
          args: [
            "cognito-idp",
            "list-user-pool-clients",
            "--user-pool-id",
            userPoolId,
          ],
        },
        {
          executable: "aws",
          args: [
            "cognito-idp",
            "describe-user-pool-client",
            "--user-pool-id",
            userPoolId,
            "--client-id",
            "existingclient",
          ],
        },
      ]);
      expect(secretStrings).toEqual(["existing-secret"]);
      expect(optionSettings(run.commands)).toContainEqual({
        Namespace: "aws:elasticbeanstalk:application:environment",
        OptionName: "COGNITO_CLIENT_ID",
        Value: "existingclient",
      });
    });

    test("refuses before changing anything when two clients have the frontend's name", async () => {
      const { run, io } = setup({
        clients: [
          { ClientId: "clientone", ClientName: "dlpnext-whunter-feature" },
          { ClientId: "clienttwo", ClientName: "dlpnext-whunter-feature" },
        ],
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /2 Cognito clients .* named dlpnext-whunter-feature \(clientone, clienttwo\)/,
      );
      expect(writes(run.commands)).toEqual([]);
    });

    test("refuses before changing anything while the secret is scheduled for deletion, e.g. just after a destroy", async () => {
      const { run, io } = setup({ secretDeleting: true });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /dlpnext\/whunter-feature\/cognito-client-secret is scheduled for deletion/,
      );
      expect(writes(run.commands)).toEqual([]);
    });

    describe("the app-settings secret", () => {
      test("refuses, changing nothing, when it doesn't exist, naming it", async () => {
        const { run, io } = setup({ appSettings: null });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(
          /The app-settings secret dlpnext\/app-settings doesn't exist\. Create it by hand .* keys RIGHTS_APPSYNC_GRAPHQL_ENDPOINT, RIGHTS_APPSYNC_API_KEY, FEEDBACK_API_ENDPOINT/,
        );
        expect(writes(run.commands)).toEqual([]);
        expect(imageCommands(run.commands)).toEqual([]);
      });

      test("refuses, changing nothing, when it lacks a key, naming the key", async () => {
        const { run, io } = setup({
          appSettings: JSON.stringify({
            ...APP_SETTINGS,
            RIGHTS_APPSYNC_API_KEY: undefined,
          }),
        });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(
          "The app-settings secret dlpnext/app-settings has no RIGHTS_APPSYNC_API_KEY key.",
        );
        expect(writes(run.commands)).toEqual([]);
      });

      test("names every missing key", async () => {
        const { run, io } = setup({
          appSettings: JSON.stringify({
            RIGHTS_APPSYNC_GRAPHQL_ENDPOINT: "https://rights.example/graphql",
          }),
        });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(
          "has no RIGHTS_APPSYNC_API_KEY, FEEDBACK_API_ENDPOINT keys.",
        );
        expect(writes(run.commands)).toEqual([]);
      });

      test("refuses, changing nothing, a key whose value is empty or not a string, naming the key", async () => {
        const { run, io } = setup({
          appSettings: JSON.stringify({
            ...APP_SETTINGS,
            RIGHTS_APPSYNC_API_KEY: "",
            FEEDBACK_API_ENDPOINT: null,
          }),
        });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(
          "The app-settings secret dlpnext/app-settings has an empty or non-string value for RIGHTS_APPSYNC_API_KEY, FEEDBACK_API_ENDPOINT.",
        );
        expect(writes(run.commands)).toEqual([]);
      });

      test("refuses one that isn't a JSON object, without quoting its value", async () => {
        for (const appSettings of [
          "da2-not-json-value",
          '"da2-a-json-string"',
          "[]",
        ]) {
          const { run, io } = setup({ appSettings });

          const error = await frontendDeploy(
            ["--backend-env", "dev"],
            undefined,
            io,
          ).catch((e: Error) => e);
          expect((error as Error).message).toMatch(
            /^The app-settings secret dlpnext\/app-settings isn't a JSON object\./,
          );
          expect((error as Error).message).not.toContain("da2-");
          expect(writes(run.commands)).toEqual([]);
        }
      });

      test("passes failures other than a missing secret through, e.g. access denied", async () => {
        const { run, io } = setup({ appSettingsDenied: true });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(/AccessDeniedException/);
        expect(writes(run.commands)).toEqual([]);
      });

      test("keeps its values out of command lines, settings and output", async () => {
        const { run, io, output } = setup();

        await frontendDeploy(["--backend-env", "dev"], undefined, io);

        const everything = JSON.stringify([run.commands, output]);
        for (const value of Object.values(APP_SETTINGS)) {
          expect(everything).not.toContain(value);
        }
      });
    });

    test("updates an existing secret, and reuses an existing version, e.g. after a failed first run", async () => {
      const { run, io, secretStrings } = setup({
        secretExists: true,
        versionExists: true,
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      const created = writes(run.commands).map(({ args }) =>
        args.slice(0, 2).join(" "),
      );
      expect(created).toContain("secretsmanager put-secret-value");
      expect(created).not.toContain("secretsmanager create-secret");
      expect(created).not.toContain("s3 cp");
      expect(created).not.toContain(
        "elasticbeanstalk create-application-version",
      );
      expect(secretStrings).toEqual(["new-secret"]);
    });

    test("bundles Dockerrun.aws.json with the commit's .ebextensions and .platform/nginx", async () => {
      const { run, io } = setup({ imageExists: true });

      await frontendDeploy(["--backend-env", "dev"], undefined, io);

      expect(run.commands.filter(({ args }) => args[0] === "archive")).toEqual([
        bundleCommand,
      ]);
    });

    test("--production picks the larger instance type", async () => {
      const { run, io } = setup();

      await frontendDeploy(
        ["--backend-env", "dev", "--production"],
        undefined,
        io,
      );

      expect(optionSettings(run.commands)).toContainEqual({
        Namespace: "aws:ec2:instances",
        OptionName: "InstanceTypes",
        Value: "t3.medium",
      });
    });

    test("never sets a setting that .ebextensions owns", async () => {
      const owned = committedOptions();
      const { run, io } = setup();

      await frontendDeploy(["--backend-env", "dev"], undefined, io);

      expect(
        run.commands.filter(({ args }) =>
          /^(update-environment|update-configuration-template|create-configuration-template)$/.test(
            args[1] ?? "",
          ),
        ),
      ).toEqual([]);
      const settings = optionSettings(run.commands) as {
        Namespace: string;
        OptionName: string;
      }[];
      expect(settings.length).toBeGreaterThan(0);
      expect(
        settings.filter(
          ({ Namespace, OptionName }) =>
            owned[Namespace]?.[OptionName] !== undefined,
        ),
      ).toEqual([]);
    });

    test("keeps the client secret out of the plain-text environment properties and command lines", async () => {
      const { run, io } = setup();

      await frontendDeploy(["--backend-env", "dev"], undefined, io);

      expect(
        run.commands.filter(({ args }) =>
          args.some((arg) => arg.includes("new-secret")),
        ),
      ).toEqual([]);
      expect(
        (
          optionSettings(run.commands) as {
            Namespace: string;
            OptionName: string;
          }[]
        ).filter(({ OptionName }) => OptionName === "COGNITO_CLIENT_SECRET"),
      ).toEqual([
        {
          Namespace: "aws:elasticbeanstalk:application:environmentsecrets",
          OptionName: "COGNITO_CLIENT_SECRET",
          Value: secretArn,
        },
      ]);
    });

    test("keeps waiting while the environment is launching", async () => {
      const { run, io } = setup({ launchingWaits: 2 });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(
        run.commands.filter(({ args }) => args[1] === "wait"),
      ).toHaveLength(3);
      expect(writes(run.commands).at(-1)!.args[1]).toBe(
        "change-resource-record-sets",
      );
    });

    test("waits for the new environment, not a terminated one with the same name", async () => {
      const { run, io } = setup({ previouslyTerminated: true });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);
      expect(writes(run.commands).at(-1)!.args[1]).toBe(
        "change-resource-record-sets",
      );
    });

    test("gives up, with no DNS record, when the environment never becomes ready", async () => {
      const { run, io } = setup({ launchingWaits: 99 });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /dlpnext-whunter-feature did not become ready \(status Launching\)/,
      );
      expect(
        run.commands.filter(
          ({ args }) =>
            args[0] === "route53" && args[1] === "change-resource-record-sets",
        ),
      ).toEqual([]);
    });
  });

  describe("a later deploy", () => {
    test("checks the tags, upserts the DNS record, then builds the commit's version and updates the environment to it", async () => {
      // No lifecycle policy: a redeploy still leaves the application alone.
      const { run, io, output } = setup({
        appExists: true,
        hasPolicy: false,
        environmentExists: true,
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      // Read before the prompt, for the site the plan shows, and again by
      // the deploy's own checks.
      const readTags = {
        executable: "aws",
        args: [
          "elasticbeanstalk",
          "list-tags-for-resource",
          "--resource-arn",
          environmentArn,
        ],
      };
      expect(
        run.commands.filter(({ args }) => args[1] === "list-tags-for-resource"),
      ).toEqual([readTags, readTags]);
      expect(run.commands).toContainEqual(bundleCommand);
      expect(writesAfterRecord(run.commands)).toEqual([
        {
          executable: "aws",
          args: ["elasticbeanstalk", "create-storage-location"],
        },
        {
          executable: "aws",
          args: [
            "s3",
            "cp",
            expect.stringMatching(/whunter-feature-0123456\.zip$/),
            `s3://${bucket}/dlpnext/whunter-feature-0123456.zip`,
          ],
        },
        {
          executable: "aws",
          args: [
            "elasticbeanstalk",
            "create-application-version",
            "--application-name",
            "dlpnext",
            "--version-label",
            "whunter-feature-0123456",
            "--description",
            `Docker image ${commit} of whunter/feature`,
            "--source-bundle",
            `S3Bucket=${bucket},S3Key=dlpnext/whunter-feature-0123456.zip`,
          ],
        },
        {
          executable: "aws",
          args: [
            "elasticbeanstalk",
            "update-environment",
            "--application-name",
            "dlpnext",
            "--environment-name",
            "dlpnext-whunter-feature",
            "--version-label",
            "whunter-feature-0123456",
          ],
        },
      ]);
      expect(output.join("\n")).toMatch(
        /dlpnext-whunter-feature is running whunter-feature-0123456 \(Ready, health Green\)/,
      );
    });

    test("leaves the app settings as they are, without reading the secret", async () => {
      const { run, io } = setup({
        appExists: true,
        environmentExists: true,
        appSettings: null,
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(
        run.commands.filter(({ args }) => args[1] === "get-secret-value"),
      ).toEqual([]);
    });

    test("waits for the update to finish before reporting status and health", async () => {
      const { run, io, output } = setup({
        appExists: true,
        environmentExists: true,
        health: "Yellow",
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      const steps = run.commands.map(({ args }) => args[1]);
      const update = steps.indexOf("update-environment");
      expect(update).toBeGreaterThan(-1);
      expect(run.commands[update + 1]).toEqual({
        executable: "aws",
        args: [
          "elasticbeanstalk",
          "wait",
          "environment-updated",
          "--application-name",
          "dlpnext",
          "--environment-names",
          "dlpnext-whunter-feature",
          "--no-include-deleted",
        ],
      });
      expect(output.at(-1)).toMatch(
        /dlpnext-whunter-feature is running whunter-feature-0123456 \(Ready, health Yellow\)/,
      );
    });

    test("fails when the update doesn't leave the environment on the new version, e.g. rolled back", async () => {
      const { io } = setup({
        appExists: true,
        environmentExists: true,
        updateFails: true,
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /dlpnext-whunter-feature is running whunter-feature-fedcba9, not whunter-feature-0123456.*describe-events --environment-name dlpnext-whunter-feature/s,
      );
    });

    test("fails when the update logs errors, even if the environment shows the new version", async () => {
      const { run, io } = setup({
        appExists: true,
        environmentExists: true,
        health: "Red",
        updateErrors: ["Incorrect application version found on all instances."],
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /dlpnext-whunter-feature failed to deploy whunter-feature-0123456:\n {2}Incorrect application version found on all instances\.\n.*describe-events --environment-name dlpnext-whunter-feature/s,
      );
      expect(run.commands.at(-1)!.args).toEqual([
        "elasticbeanstalk",
        "describe-events",
        "--application-name",
        "dlpnext",
        "--environment-name",
        "dlpnext-whunter-feature",
        "--start-time",
        updatedAt,
        "--severity",
        "ERROR",
      ]);
    });

    test.each(["Launching", "Updating"])(
      "waits for an environment that is %s, e.g. after a first deploy cut short, then writes its DNS record and deploys",
      async (environmentStatus) => {
        const { run, io } = setup({
          appExists: true,
          environmentExists: true,
          environmentStatus,
        });

        expect(
          await frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).toBe(0);

        const steps = run.commands
          .map(({ args }) => `${args[0]} ${args[1]}`)
          .filter((step) =>
            /^(elasticbeanstalk (wait|update-environment)|route53 change-resource-record-sets)$/.test(
              step,
            ),
          );
        expect(steps).toEqual([
          "elasticbeanstalk wait",
          "route53 change-resource-record-sets",
          "elasticbeanstalk update-environment",
          "elasticbeanstalk wait",
        ]);
        const wait = run.commands.find(({ args }) => args[1] === "wait")!;
        expect(wait.args[2]).toBe(
          environmentStatus === "Launching"
            ? "environment-exists"
            : "environment-updated",
        );
        const record = run.commands.find(
          ({ args }) => args[1] === "change-resource-record-sets",
        )!;
        expect(JSON.parse(record.args[5]).Changes[0].ResourceRecordSet).toEqual(
          {
            Name: "whunter-feature.dlp-access-dev.dlp.cloud.lib.vt.edu",
            Type: "CNAME",
            TTL: 300,
            ResourceRecords: [
              {
                Value: "dlpnext-whunter-feature.us-east-1.elasticbeanstalk.com",
              },
            ],
          },
        );
      },
    );

    describe("the site, REP_TYPE", () => {
      const iawaTags = {
        "dlpnext:branch": "whunter/feature",
        "dlpnext:backend-env": "dev",
        "dlpnext:rep-type": "iawa",
      };

      test("is kept, and the plan shows the environment's, not the default", async () => {
        const { run, io, output, questions } = setup({
          appExists: true,
          environmentExists: true,
          tags: iawaTags,
        });
        io.ask = async (question) => {
          questions.push(question);
          expect(output.join("\n")).toMatch(
            /Site \(REP_TYPE\)\s+iawa \(set when the frontend was created: a redeploy keeps it\)\n/,
          );
          return "yes";
        };

        expect(
          await frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).toBe(0);

        expect(questions).toHaveLength(1);
        const update = run.commands.find(
          ({ args }) => args[1] === "update-environment",
        );
        expect(update!.args).not.toContain("--option-settings");
        expect(update!.args).not.toContain("--tags");
      });

      test("deploys when --rep-type names the site it already serves, in any case", async () => {
        const { io } = setup({
          appExists: true,
          environmentExists: true,
          tags: iawaTags,
        });

        expect(
          await frontendDeploy(
            ["--backend-env", "dev", "--rep-type", "IAWA"],
            undefined,
            io,
          ),
        ).toBe(0);
      });

      test("refuses before the prompt, changing nothing, a --rep-type other than the site it serves, with destroy-and-redeploy guidance", async () => {
        const { run, io, questions } = setup({
          appExists: true,
          environmentExists: true,
          tags: iawaTags,
        });

        await expect(
          frontendDeploy(
            ["--backend-env", "dev", "--rep-type", "federated"],
            undefined,
            io,
          ),
        ).rejects.toThrow(
          /dlpnext-whunter-feature serves site "iawa", not "federated".*npm run frontend:destroy -- --backend-env dev --branch whunter\/feature\n.*npm run frontend:deploy -- --backend-env dev --branch whunter\/feature --rep-type federated/s,
        );
        expect(questions).toEqual([]);
        expect(writes(run.commands)).toEqual([]);
      });

      test("shows a frontend created before --rep-type, with no tag, as serving the default site", async () => {
        const { io, output } = setup({
          appExists: true,
          environmentExists: true,
        });

        expect(
          await frontendDeploy(
            ["--backend-env", "dev", "--rep-type", "federated"],
            undefined,
            io,
          ),
        ).toBe(0);
        expect(output.join("\n")).toMatch(
          /Site \(REP_TYPE\)\s+federated \(no dlpnext:rep-type tag: REP_TYPE is unset, so the app uses federated\)/,
        );
      });

      test("refuses another --rep-type for a frontend created before --rep-type, which serves the default site", async () => {
        const { io } = setup({ appExists: true, environmentExists: true });

        await expect(
          frontendDeploy(
            ["--backend-env", "dev", "--rep-type", "iawa"],
            undefined,
            io,
          ),
        ).rejects.toThrow(/serves site "federated", not "iawa"/);
      });
    });

    test("refuses, changing nothing, an environment that is terminating", async () => {
      const { run, io } = setup({
        appExists: true,
        environmentExists: true,
        environmentStatus: "Terminating",
      });

      await expect(
        frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).rejects.toThrow(
        /dlpnext-whunter-feature is Terminating, so it can't take a deploy/,
      );
      expect(writes(run.commands)).toEqual([]);
    });

    test("redeploying a commit already deployed reuses its existing version and image", async () => {
      const { run, io, output } = setup({
        appExists: true,
        environmentExists: true,
        versionExists: true,
        imageExists: true,
      });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);

      expect(
        run.commands
          .filter(({ executable }) => executable === "git")
          .map(({ args }) => args[0]),
      ).not.toContain("archive");
      expect(writesAfterRecord(run.commands)).toEqual([
        {
          executable: "aws",
          args: [
            "elasticbeanstalk",
            "update-environment",
            "--application-name",
            "dlpnext",
            "--environment-name",
            "dlpnext-whunter-feature",
            "--version-label",
            "whunter-feature-0123456",
          ],
        },
      ]);
      expect(output.join("\n")).toMatch(
        /Deploying the existing version whunter-feature-0123456 to dlpnext-whunter-feature/,
      );
    });

    test.each([
      [
        "a branch whose name shares the slug",
        { "dlpnext:branch": "whunter-feature", "dlpnext:backend-env": "dev" },
        /dlpnext-whunter-feature is the frontend for branch "whunter-feature", not "whunter\/feature".*Destroy the frontend and deploy again to recreate it/s,
      ],
      [
        "another backend",
        {
          "dlpnext:branch": "whunter/feature",
          "dlpnext:backend-env": "f-search",
        },
        /dlpnext-whunter-feature uses backend env "f-search", not "dev".*Destroy the frontend and deploy again to recreate it/s,
      ],
      [
        "nothing, without the tags",
        {},
        /dlpnext-whunter-feature has no dlpnext:branch or dlpnext:backend-env tag.*Destroy the frontend and deploy again to recreate it/s,
      ],
    ])(
      "refuses, changing nothing, an environment tagged for %s",
      async (_, tags, error) => {
        const { run, io } = setup({
          appExists: true,
          environmentExists: true,
          tags,
        });

        await expect(
          frontendDeploy(["--backend-env", "dev"], undefined, io),
        ).rejects.toThrow(error);

        expect(writes(run.commands)).toEqual([]);
      },
    );
  });

  test.each(["", "no", "n", "yess"])(
    "answering %p changes nothing",
    async (answer) => {
      const { run, io, questions, output } = setup({ answer });

      expect(
        await frontendDeploy(["--backend-env", "dev"], undefined, io),
      ).toBe(1);

      expect(questions).toHaveLength(1);
      expect(writes(run.commands)).toEqual([]);
      expect(output).toContain("Not deployed.");
    },
  );

  test("prints the plan, the commit and the uncommitted changes left out, before asking", async () => {
    const { io, output } = setup({
      status: " M src/app/page.tsx\n?? notes.txt\n",
    });

    await frontendDeploy(["--backend-env", "dev"], undefined, io);

    const printed = output.join("\n");
    expect(printed).toMatch(/dlpnext-whunter-feature/);
    expect(printed).toMatch(/https:\/\/whunter-feature\.dlp-access-dev/);
    expect(printed).toMatch(/commit 0123456789abcdef0123456789abcdef01234567/);
    expect(printed).toMatch(
      /Uncommitted changes are not deployed:\n {3}M src\/app\/page.tsx\n {2}\?\? notes.txt/,
    );
  });

  test("--branch names the frontend on a detached HEAD", async () => {
    const { io, output } = setup({ branch: "" });

    await frontendDeploy(
      ["--backend-env", "dev", "--branch", "other/Thing"],
      undefined,
      io,
    );

    expect(output.join("\n")).toMatch(/dlpnext-other-thing/);
  });

  test("--branch matching the checked-out branch deploys", async () => {
    const { io } = setup({ appExists: true });

    expect(
      await frontendDeploy(
        ["--backend-env", "dev", "--branch", "whunter/feature"],
        undefined,
        io,
      ),
    ).toBe(0);
  });

  test("refuses --branch naming another branch than the checked-out one, before changing anything", async () => {
    const { run, io } = setup();

    await expect(
      frontendDeploy(
        ["--backend-env", "dev", "--branch", "other/Thing"],
        undefined,
        io,
      ),
    ).rejects.toThrow(
      /--branch "other\/Thing" doesn't match the checked-out branch "whunter\/feature"/,
    );
    expect(writes(run.commands)).toEqual([]);
    expect(run.commands).not.toContainEqual({
      executable: "git",
      args: ["rev-parse", "--verify", "HEAD"],
    });
  });

  test("refuses a detached HEAD without --branch, before changing anything", async () => {
    const { run, io } = setup({ branch: "" });

    await expect(
      frontendDeploy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(/--branch/);
    expect(writes(run.commands)).toEqual([]);
  });

  test("the production backend gets a highlighted warning and question", async () => {
    // The fake only knows dev's parameters, which an existing frontend doesn't read.
    const { io, questions, output } = setup({
      appExists: true,
      environmentExists: true,
      tags: {
        "dlpnext:branch": "whunter/feature",
        "dlpnext:backend-env": "production",
      },
    });
    io.alert = (text) => `<red>${text}</red>`;

    await frontendDeploy(["--backend-env", "production"], undefined, io);

    expect(output.join("\n")).toMatch(
      /<red>!+\n!! {2}WARNING: THIS DEPLOYS TO THE PRODUCTION ENVIRONMENT[\s\S]*--production is not set/,
    );
    expect(questions).toEqual([
      '<red>Deploy to PRODUCTION? Type "yes" or "y" to continue: </red>',
    ]);
  });

  test("--yes in CI skips the prompt", async () => {
    const { run, io, questions } = setup({ appExists: true, answer: "no" });

    expect(
      await frontendDeploy(["--backend-env", "dev", "--yes"], "true", io),
    ).toBe(0);

    expect(questions).toEqual([]);
    expect(writes(run.commands)).not.toEqual([]);
  });

  test("--yes outside CI is refused before any command runs", async () => {
    const { run, io } = setup();

    await expect(
      frontendDeploy(["--backend-env", "dev", "-y"], undefined, io),
    ).rejects.toThrow(/only applies in CI/);
    expect(run.commands).toEqual([]);
  });

  test.each([
    [[], /Missing backend env: pass --backend-env <env>/],
    [["--backend-env", ""], /Missing backend env: pass --backend-env <env>/],
    [["--backend-env", "dev", "--bogus"], /Unknown option '--bogus'/],
  ])("rejects the arguments %p", async (argv, error) => {
    const { io } = setup();
    await expect(frontendDeploy(argv, undefined, io)).rejects.toThrow(error);
  });
});

describe("frontendDestroy", () => {
  const userPoolId = "us-east-1_AbCdEfGhI";
  const environmentArn = `arn:aws:elasticbeanstalk:us-east-1:${awsAccountId}:environment/dlpnext/dlpnext-whunter-feature`;
  const endpoint = "dlpnext-whunter-feature.us-east-1.elasticbeanstalk.com";
  const domainName = "whunter-feature.dlp-access-dev.dlp.cloud.lib.vt.edu";
  const secretName = "dlpnext/whunter-feature/cognito-client-secret";
  const record = {
    Name: `${domainName}.`,
    Type: "CNAME",
    TTL: 300,
    ResourceRecords: [{ Value: endpoint }],
  };
  const frontendClient = {
    ClientId: "frontendclient",
    ClientName: "dlpnext-whunter-feature",
  };
  const otherClient = {
    ClientId: "otherclient",
    ClientName: "dlpnext-whunter-other",
  };

  const flagValue = (args: readonly string[], name: string) =>
    args[args.indexOf(name) + 1];

  /**
   * Fakes a frontend's AWS state, removing pieces as commands delete them.
   * `failOnce` names an `aws <service> <operation>` that fails the first
   * time it runs, as if the connection dropped.
   */
  function setup({
    answer = "yes",
    environment = "Ready" as string | undefined,
    tags = {
      "dlpnext:branch": "whunter/feature",
      "dlpnext:backend-env": "dev",
    } as Record<string, string>,
    terminatingWaits = 0,
    recordExists = true,
    clients = [otherClient, frontendClient],
    secretExists = true,
    failOnce = undefined as string | undefined,
    userPoolIdParameter = true,
  } = {}) {
    const state = {
      environment,
      recordExists,
      clients: [...clients],
      secretExists,
    };
    let waitsLeft = terminatingWaits;
    let failure = failOnce;
    const json = (value: unknown) => JSON.stringify(value);
    const run = fakeRunner(({ executable, args }) => {
      const command = [executable, ...args].join(" ");
      if (command === "git branch --show-current") return "whunter/feature\n";
      if (executable !== "aws") {
        throw new Error(`unexpected command: ${command}`);
      }
      const operation = `${args[0]} ${args[1]}`;
      if (operation === failure) {
        failure = undefined;
        throw new CommandError("aws", 255, "Connection was closed");
      }
      switch (operation) {
        case "sts get-caller-identity":
          return json({ Account: awsAccountId });
        case "ssm get-parameter":
          expect(flagValue(args, "--name")).toBe(
            "/dlp-access-next/dev/user-pool-id",
          );
          if (!userPoolIdParameter) {
            throw new CommandError("aws", 254, "ParameterNotFound");
          }
          return json({ Parameter: { Value: userPoolId } });
        case "elasticbeanstalk describe-environments":
          expect(args).toContain("--no-include-deleted");
          return json({
            Environments: state.environment
              ? [
                  {
                    EnvironmentName: "dlpnext-whunter-feature",
                    EnvironmentArn: environmentArn,
                    CNAME: endpoint,
                    Status: state.environment,
                    Health: "Green",
                  },
                ]
              : [],
          });
        case "elasticbeanstalk list-tags-for-resource":
          return json({
            ResourceArn: environmentArn,
            ResourceTags: Object.entries(tags).map(([Key, Value]) => ({
              Key,
              Value,
            })),
          });
        case "elasticbeanstalk terminate-environment":
          if (state.environment !== "Ready") {
            throw new CommandError("aws", 254, "InvalidParameterValue");
          }
          state.environment = "Terminating";
          return "{}";
        case "elasticbeanstalk wait":
          if (args[2] !== "environment-terminated") {
            // A launch or update in progress finishes.
            state.environment = "Ready";
            return "";
          }
          if (waitsLeft > 0) {
            waitsLeft--;
            throw new CommandError(
              "aws",
              255,
              "Waiter EnvironmentTerminated failed: Max attempts exceeded",
            );
          }
          state.environment = undefined;
          return "";
        case "route53 list-hosted-zones-by-name":
          return json({
            HostedZones: [
              {
                Id: "/hostedzone/Z0123456789",
                Name: "dlp.cloud.lib.vt.edu.",
                Config: { PrivateZone: false },
              },
            ],
          });
        case "route53 list-resource-record-sets":
          // Records are listed from the start name on, so once the CNAME is
          // gone the next record, someone else's, comes back.
          return json({
            ResourceRecordSets: [
              ...(state.recordExists ? [record] : []),
              {
                Name: "x-other.dlp-access-dev.dlp.cloud.lib.vt.edu.",
                Type: "CNAME",
                TTL: 300,
                ResourceRecords: [{ Value: "elsewhere.example.com" }],
              },
            ],
          });
        case "route53 change-resource-record-sets":
          if (!state.recordExists) {
            throw new CommandError("aws", 254, "InvalidChangeBatch");
          }
          state.recordExists = false;
          return "{}";
        case "cognito-idp list-user-pool-clients":
          expect(flagValue(args, "--user-pool-id")).toBe(userPoolId);
          return json({ UserPoolClients: state.clients });
        case "cognito-idp delete-user-pool-client": {
          const id = flagValue(args, "--client-id");
          if (!state.clients.some(({ ClientId }) => ClientId === id)) {
            throw new CommandError("aws", 254, "ResourceNotFoundException");
          }
          state.clients = state.clients.filter(
            ({ ClientId }) => ClientId !== id,
          );
          return "";
        }
        case "secretsmanager list-secrets":
          return json({
            SecretList: [
              // A prefix match, which the name filter also returns.
              { Name: `${secretName}-old` },
              ...(state.secretExists ? [{ Name: secretName }] : []),
            ],
          });
        case "secretsmanager delete-secret":
          if (!state.secretExists) {
            throw new CommandError("aws", 254, "ResourceNotFoundException");
          }
          state.secretExists = false;
          return "{}";
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const questions: string[] = [];
    const output: string[] = [];
    const io: { -readonly [K in keyof FrontendIO]: FrontendIO[K] } = {
      alert: (text) => text,
      runner: () => run,
      ask: async (question) => {
        questions.push(question);
        return answer;
      },
      log: (text) => output.push(text),
    };
    return { run, io, state, questions, output };
  }

  /** The commands that change something in AWS, and the waits between them. */
  const teardown = (commands: Command[]) =>
    commands.filter(({ args }) =>
      /^(wait|terminate-.*|delete-.*|change-.*)$/.test(args[1] ?? ""),
    );

  const gone = {
    environment: undefined,
    recordExists: false,
    clients: [otherClient],
    secretExists: false,
  };

  test("removes a complete frontend: environment, CNAME, Cognito client, then secret", async () => {
    const { run, io, state } = setup();

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );

    expect(teardown(run.commands)).toEqual([
      {
        executable: "aws",
        args: [
          "elasticbeanstalk",
          "terminate-environment",
          "--environment-name",
          "dlpnext-whunter-feature",
        ],
      },
      {
        executable: "aws",
        args: [
          "elasticbeanstalk",
          "wait",
          "environment-terminated",
          "--application-name",
          "dlpnext",
          "--environment-names",
          "dlpnext-whunter-feature",
        ],
      },
      {
        executable: "aws",
        args: [
          "route53",
          "change-resource-record-sets",
          "--hosted-zone-id",
          "Z0123456789",
          "--change-batch",
          expect.any(String),
        ],
      },
      {
        executable: "aws",
        args: [
          "cognito-idp",
          "delete-user-pool-client",
          "--user-pool-id",
          userPoolId,
          "--client-id",
          "frontendclient",
        ],
      },
      {
        executable: "aws",
        args: [
          "secretsmanager",
          "delete-secret",
          "--secret-id",
          secretName,
          "--force-delete-without-recovery",
        ],
      },
    ]);
    expect(
      JSON.parse(flagValue(teardown(run.commands)[2].args, "--change-batch")),
    ).toEqual({ Changes: [{ Action: "DELETE", ResourceRecordSet: record }] });
    expect(state).toEqual(gone);
  });

  test.each([
    "elasticbeanstalk terminate-environment",
    "route53 list-resource-record-sets",
    "route53 change-resource-record-sets",
    "cognito-idp list-user-pool-clients",
    "cognito-idp delete-user-pool-client",
    "secretsmanager list-secrets",
    "secretsmanager delete-secret",
  ])("a re-run after %s fails finishes the teardown", async (failOnce) => {
    const { io, state } = setup({ failOnce });

    await expect(
      frontendDestroy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(/Connection was closed/);
    expect(state).not.toEqual(gone);

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );
    expect(state).toEqual(gone);
  });

  test.each([
    [
      "nothing left",
      {
        environment: undefined,
        recordExists: false,
        clients: [otherClient],
        secretExists: false,
      },
    ],
    [
      "only a client and secret, from a deploy that failed before the environment",
      { environment: undefined, recordExists: false },
    ],
    ["no CNAME, from a deploy that gave up waiting", { recordExists: false }],
    [
      "only the secret",
      { environment: undefined, recordExists: false, clients: [otherClient] },
    ],
    [
      "only the environment",
      { recordExists: false, clients: [otherClient], secretExists: false },
    ],
  ])("skips what is missing from a frontend with %s", async (_, pieces) => {
    const { io, state, output } = setup(pieces);

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );
    expect(state).toEqual(gone);
    expect(output.join("\n")).toMatch(/already gone/);
  });

  test("deletes every client with the frontend's name", async () => {
    const duplicate = { ...frontendClient, ClientId: "duplicateclient" };
    const { io, state } = setup({
      clients: [frontendClient, otherClient, duplicate],
    });

    await frontendDestroy(["--backend-env", "dev"], undefined, io);

    expect(state.clients).toEqual([otherClient]);
  });

  test("a re-run while the environment is terminating waits for it, then finishes", async () => {
    const { run, io, state } = setup({ environment: "Terminating" });

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );
    expect(
      run.commands.filter(({ args }) => args[1] === "terminate-environment"),
    ).toEqual([]);
    expect(state).toEqual(gone);
  });

  test("keeps waiting while the environment is terminating", async () => {
    const { run, io, state } = setup({ terminatingWaits: 2 });

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );
    expect(run.commands.filter(({ args }) => args[1] === "wait")).toHaveLength(
      3,
    );
    expect(state).toEqual(gone);
  });

  test("gives up, deleting nothing else, when the environment never terminates", async () => {
    const { run, io, state } = setup({ terminatingWaits: 99 });

    await expect(
      frontendDestroy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(
      /dlpnext-whunter-feature did not terminate \(status Terminating\)/,
    );
    expect(teardown(run.commands).map(({ args }) => args[1])).toEqual([
      "terminate-environment",
      "wait",
      "wait",
      "wait",
      "wait",
    ]);
    expect(state.secretExists).toBe(true);
  });

  test("a re-run after giving up on the wait finishes the teardown", async () => {
    const { io, state } = setup({ terminatingWaits: 4 });

    await expect(
      frontendDestroy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(/did not terminate/);
    expect(state.environment).toBe("Terminating");

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );
    expect(state).toEqual(gone);
  });

  test.each([
    ["Launching", "environment-exists"],
    ["Updating", "environment-updated"],
  ])(
    "waits for an environment that is %s to settle, then terminates it",
    async (environment, waiter) => {
      const { run, io, state } = setup({ environment });

      expect(
        await frontendDestroy(["--backend-env", "dev"], undefined, io),
      ).toBe(0);
      expect(
        teardown(run.commands)
          .slice(0, 3)
          .map(({ args }) => (args[1] === "wait" ? args[2] : args[1])),
      ).toEqual([waiter, "terminate-environment", "environment-terminated"]);
      expect(state).toEqual(gone);
    },
  );

  test("removes the environment and CNAME even when the backend's user pool parameter is gone", async () => {
    const { io, state } = setup({ userPoolIdParameter: false });

    await expect(
      frontendDestroy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(/ParameterNotFound/);
    expect(state.environment).toBeUndefined();
    expect(state.recordExists).toBe(false);
  });

  test("refuses, changing nothing, an environment tagged for another backend", async () => {
    const { run, io, state } = setup({
      tags: {
        "dlpnext:branch": "whunter/feature",
        "dlpnext:backend-env": "f-search",
      },
    });

    await expect(
      frontendDestroy(["--backend-env", "dev"], undefined, io),
    ).rejects.toThrow(
      /dlpnext-whunter-feature uses backend env "f-search", not "dev".*--backend-env f-search/s,
    );
    expect(teardown(run.commands)).toEqual([]);
    expect(state.environment).toBe("Ready");
  });

  test("destroys an environment tagged for a branch that shares the slug, as deploy's refusal says to", async () => {
    const { io, state } = setup({
      tags: {
        "dlpnext:branch": "whunter-feature",
        "dlpnext:backend-env": "dev",
      },
    });

    expect(await frontendDestroy(["--backend-env", "dev"], undefined, io)).toBe(
      0,
    );
    expect(state).toEqual(gone);
  });

  test.each(["", "no", "n", "yess"])(
    "answering %p changes nothing",
    async (answer) => {
      const { run, io, questions, output } = setup({ answer });

      expect(
        await frontendDestroy(["--backend-env", "dev"], undefined, io),
      ).toBe(1);

      expect(questions).toEqual(['Destroy? Type "yes" or "y" to continue: ']);
      expect(teardown(run.commands)).toEqual([]);
      expect(output).toContain("Not destroyed.");
    },
  );

  test("prints what it is about to destroy before asking", async () => {
    const { io, output } = setup({ answer: "no" });

    await frontendDestroy(
      ["--backend-env", "dev", "--branch", "whunter/feature"],
      undefined,
      io,
    );

    const printed = output.join("\n");
    expect(printed).toMatch(/dlpnext-whunter-feature/);
    expect(printed).toMatch(/whunter-feature\.dlp-access-dev/);
    expect(printed).toMatch(/dlpnext\/whunter-feature\/cognito-client-secret/);
  });

  test("the production backend gets a highlighted question", async () => {
    const { io, questions } = setup({ answer: "no" });
    io.alert = (text) => `<red>${text}</red>`;

    await frontendDestroy(["--backend-env", "production"], undefined, io);

    expect(questions).toEqual([
      '<red>Destroy this frontend of the PRODUCTION backend? Type "yes" or "y" to continue: </red>',
    ]);
  });

  test("--yes in CI skips the prompt", async () => {
    const { io, questions, state } = setup({ answer: "no" });

    expect(
      await frontendDestroy(["--backend-env", "dev", "--yes"], "true", io),
    ).toBe(0);
    expect(questions).toEqual([]);
    expect(state).toEqual(gone);
  });

  test.each([
    [["--backend-env", "dev", "-y"], /only applies in CI/],
    [[], /Missing backend env: pass --backend-env <env>/],
    [["--backend-env", "dev", "--production"], /Unknown option '--production'/],
  ])(
    "rejects the arguments %p before any command runs",
    async (argv, error) => {
      const { run, io } = setup();

      await expect(frontendDestroy(argv, undefined, io)).rejects.toThrow(error);
      expect(run.commands).toEqual([]);
    },
  );
});

describe("frontendStatus", () => {
  const commit = "0123abcdef0123456789abcdef0123456789abcd";
  const imageUri = `${awsAccountId}.dkr.ecr.us-east-1.amazonaws.com/dlpnext:${commit}`;
  const userPoolId = "us-east-1_AbCdEfGhI";
  const environmentArn = `arn:aws:elasticbeanstalk:us-east-1:${awsAccountId}:environment/dlpnext/dlpnext-whunter-feature`;
  const endpoint = "dlpnext-whunter-feature.us-east-1.elasticbeanstalk.com";
  const secretName = "dlpnext/whunter-feature/cognito-client-secret";
  const secretValue = "s3cr3t-client-secret-value";
  const issuer = `https://cognito-idp.us-east-1.amazonaws.com/${userPoolId}`;

  /** Fakes a deployed frontend; secret values are there to be read, and must never be. */
  function setup({
    environment = true,
    tags = {
      "dlpnext:branch": "whunter/feature",
      "dlpnext:backend-env": "pre-production",
    } as Record<string, string>,
    environmentStatus = "Ready",
    platform = SOLUTION_STACK as string | null,
    versionLabel = "whunter-feature-0123abc" as string | null,
    versionDescription = `Docker image ${commit} of whunter/feature` as
      string | null,
    variables = { REP_TYPE: "iawa" } as Record<string, string>,
    versionsError = undefined as string | undefined,
  } = {}) {
    const json = (value: unknown) => JSON.stringify(value);
    const run = fakeRunner(({ executable, args }) => {
      const command = [executable, ...args].join(" ");
      if (command === "git branch --show-current") return "whunter/feature\n";
      if (executable !== "aws") {
        throw new Error(`unexpected command: ${command}`);
      }
      switch (`${args[0]} ${args[1]}`) {
        case "elasticbeanstalk describe-environments":
          expect(args).toContain("--no-include-deleted");
          return json({
            Environments: environment
              ? [
                  {
                    EnvironmentName: "dlpnext-whunter-feature",
                    EnvironmentArn: environmentArn,
                    CNAME: endpoint,
                    Status: environmentStatus,
                    Health: "Green",
                    SolutionStackName: platform ?? undefined,
                    VersionLabel: versionLabel ?? undefined,
                  },
                ]
              : [],
          });
        case "elasticbeanstalk describe-application-versions":
          expect(args).toEqual(
            expect.arrayContaining(["--version-labels", versionLabel]),
          );
          if (versionsError !== undefined) {
            throw new CommandError("aws", 254, versionsError);
          }
          return json({
            ApplicationVersions:
              versionDescription === null
                ? []
                : [
                    {
                      VersionLabel: versionLabel,
                      Description: versionDescription,
                    },
                  ],
          });
        case "elasticbeanstalk list-tags-for-resource":
          return json({
            ResourceTags: Object.entries(tags).map(([Key, Value]) => ({
              Key,
              Value,
            })),
          });
        case "elasticbeanstalk describe-configuration-settings": {
          const setting = (
            Namespace: string,
            OptionName: string,
            Value: string,
          ) => ({ Namespace, OptionName, Value });
          const env = "aws:elasticbeanstalk:application:environment";
          return json({
            ConfigurationSettings: [
              {
                OptionSettings: [
                  setting("aws:ec2:instances", "InstanceTypes", "t3.small"),
                  setting(env, "COGNITO_ISSUER", issuer),
                  setting(env, "COGNITO_CLIENT_ID", "frontendclient"),
                  setting(env, "COGNITO_IDENTITY_PROVIDER", "VTGateway"),
                  ...Object.entries(variables).map(([name, value]) =>
                    setting(env, name, value),
                  ),
                  setting(
                    "aws:elasticbeanstalk:application:environmentsecrets",
                    "COGNITO_CLIENT_SECRET",
                    `arn:aws:secretsmanager:us-east-1:${awsAccountId}:secret:${secretName}-AbCdEf`,
                  ),
                ],
              },
            ],
          });
        }
        case "secretsmanager get-secret-value":
          return json({ SecretString: secretValue });
        case "cognito-idp describe-user-pool-client":
          return json({
            UserPoolClient: {
              ClientId: "frontendclient",
              ClientSecret: secretValue,
            },
          });
      }
      throw new Error(`unexpected command: ${command}`);
    });
    const output: string[] = [];
    const runnerOptions: RunnerOptions[] = [];
    const io: FrontendIO = {
      alert: (text) => `<alert>${text}</alert>`,
      runner: (options) => {
        runnerOptions.push(options);
        return run;
      },
      ask: async () => {
        throw new Error("status never asks");
      },
      log: (text) => output.push(text),
    };
    return { run, io, output, runnerOptions };
  }

  test("prints how to reach the frontend and run the branch locally", async () => {
    const { io, output, run } = setup();

    expect(await frontendStatus([], io)).toBe(0);

    const text = output.join("\n");
    for (const value of [
      "whunter/feature",
      "https://whunter-feature.dlp-access-dev.dlp.cloud.lib.vt.edu",
      endpoint,
      "pre-production",
      issuer,
      "frontendclient",
      "VTGateway",
      secretName,
    ]) {
      expect(text).toContain(value);
    }
    // Read-only: nothing is changed.
    expect(
      run.commands.filter(({ args }) =>
        /^(create|update|delete|put|terminate)-/.test(args[1] ?? ""),
      ),
    ).toEqual([]);
  });

  test("never prints the client secret's value, nor reads it", async () => {
    const { io, output, run } = setup();

    await frontendStatus([], io);

    expect(output.join("\n")).not.toContain(secretValue);
    expect(run.commands.map(({ args }) => `${args[0]} ${args[1]}`)).not.toEqual(
      expect.arrayContaining([
        expect.stringMatching(/get-secret-value|describe-user-pool-client/),
      ]),
    );
  });

  test("a branch with no frontend says it isn't deployed", async () => {
    const { io, output } = setup({ environment: false });

    expect(await frontendStatus(["--branch", "someone/else"], io)).toBe(1);

    const text = output.join("\n");
    expect(text).toContain("not deployed");
    expect(text).toContain("someone/else");
  });

  test("a frontend being destroyed counts as not deployed, without reading its settings", async () => {
    const { io, output, run } = setup({ environmentStatus: "Terminating" });

    expect(await frontendStatus([], io)).toBe(1);

    expect(output.join("\n")).toContain("not deployed");
    expect(run.commands.map(({ args }) => args[1])).not.toContain(
      "describe-configuration-settings",
    );
  });

  test("--branch and --profile pick the frontend and the credentials", async () => {
    const { io, run, runnerOptions } = setup();

    await frontendStatus(
      ["--branch", "whunter/feature", "--profile", "dlp"],
      io,
    );

    expect(runnerOptions).toEqual([{ region: "us-east-1", profile: "dlp" }]);
    expect(run.commands).not.toContainEqual({
      executable: "git",
      args: ["branch", "--show-current"],
    });
    expect(
      run.commands.find(({ args }) => args[1] === "describe-environments")
        ?.args,
    ).toContain("dlpnext-whunter-feature");
  });

  test("an environment tagged for another branch that shares the slug shows that branch", async () => {
    const { io, output } = setup({
      tags: {
        "dlpnext:branch": "whunter_feature",
        "dlpnext:backend-env": "dev",
      },
    });

    await frontendStatus([], io);

    expect(output.join("\n")).toContain("whunter_feature");
  });
  /** The value of the status row labelled `label`. */
  function row(output: string[], label: string): string | undefined {
    const line = output
      .join("\n")
      .split("\n")
      .find((text) => text.trimStart().startsWith(`${label}  `));
    return line?.trimStart().slice(label.length).trim();
  }

  test("prints the running image, its commit and the platform, with no warning", async () => {
    const { io, output, run } = setup();

    expect(await frontendStatus([], io)).toBe(0);

    expect(row(output, "Image")).toBe(imageUri);
    expect(row(output, "Commit")).toBe(commit);
    expect(row(output, "Platform")).toBe(SOLUTION_STACK);
    expect(output.join("\n")).not.toContain("<alert>");
    expect(
      run.commands.find(
        ({ args }) => args[1] === "describe-application-versions",
      )?.args,
    ).toEqual(
      expect.arrayContaining([
        "--application-name",
        "dlpnext",
        "--version-labels",
        "whunter-feature-0123abc",
      ]),
    );
  });

  test("warns about a frontend still on the Node.js platform, with destroy-and-redeploy guidance", async () => {
    const nodePlatform = "64bit Amazon Linux 2023 v6.12.3 running Node.js 24";
    const { io, output } = setup({
      platform: nodePlatform,
      versionDescription: "Source bundle of whunter/feature",
    });

    expect(await frontendStatus([], io)).toBe(0);

    expect(row(output, "Platform")).toBe(nodePlatform);
    expect(row(output, "Image")).toMatch(/not a container image/);
    expect(row(output, "Commit")).toBe("none");
    expect(output.join("\n")).toMatch(
      new RegExp(
        [
          "<alert>",
          'dlpnext-whunter-feature runs on "64bit Amazon Linux 2023 v6\\.12\\.3 running Node\\.js 24", not Docker on 64bit Amazon Linux 2023',
          "npm run frontend:destroy -- --backend-env pre-production --branch whunter/feature",
          "npm run frontend:deploy -- --backend-env pre-production --branch whunter/feature",
          "stays the same; its Cognito client ID changes",
          "</alert>",
        ].join(".*"),
        "s",
      ),
    );
  });

  test("prints REP_TYPE from the environment", async () => {
    const { io, output } = setup({
      tags: {
        "dlpnext:branch": "whunter/feature",
        "dlpnext:backend-env": "pre-production",
        "dlpnext:rep-type": "iawa",
      },
    });

    await frontendStatus([], io);

    expect(row(output, "Site (REP_TYPE)")).toBe("iawa");
  });

  test("points out a dlpnext:rep-type tag that disagrees with REP_TYPE", async () => {
    const { io, output } = setup({
      tags: {
        "dlpnext:branch": "whunter/feature",
        "dlpnext:backend-env": "pre-production",
        "dlpnext:rep-type": "swva",
      },
    });

    await frontendStatus([], io);

    expect(row(output, "Site (REP_TYPE)")).toBe(
      'iawa (its dlpnext:rep-type tag says "swva")',
    );
  });

  test("a frontend with a tag but no REP_TYPE serves the app's default", async () => {
    const { io, output } = setup({
      variables: {},
      tags: {
        "dlpnext:branch": "whunter/feature",
        "dlpnext:backend-env": "pre-production",
        "dlpnext:rep-type": "iawa",
      },
    });

    await frontendStatus([], io);

    expect(row(output, "Site (REP_TYPE)")).toBe(
      'federated (REP_TYPE is unset, so the app uses its default; its dlpnext:rep-type tag says "iawa")',
    );
  });

  test("a frontend created before --rep-type serves the app's default", async () => {
    const { io, output } = setup({ variables: {} });

    await frontendStatus([], io);

    expect(row(output, "Site (REP_TYPE)")).toBe(
      "federated (REP_TYPE is unset, so the app uses its default)",
    );
  });

  test("an older environment, missing these values, still prints its status", async () => {
    const { io, output, run } = setup({
      platform: null,
      versionLabel: null,
      variables: {},
      tags: {},
    });

    expect(await frontendStatus([], io)).toBe(0);

    expect(row(output, "Image")).toBe("none: no version is running");
    expect(row(output, "Commit")).toBe("none");
    expect(row(output, "Platform")).toBe("unknown");
    expect(row(output, "Backend env")).toBe("(no tag)");
    expect(row(output, "Site (REP_TYPE)")).toMatch(/^federated /);
    expect(run.commands.map(({ args }) => args[1])).not.toContain(
      "describe-application-versions",
    );
  });

  test("a running version the application no longer lists has an unknown image", async () => {
    const { io, output } = setup({ versionDescription: null });

    expect(await frontendStatus([], io)).toBe(0);

    expect(row(output, "Image")).toBe(
      "unknown: the application has no version whunter-feature-0123abc",
    );
    expect(row(output, "Commit")).toBe("unknown");
  });

  test("a version that can't be read leaves the image unknown, and the rest still prints", async () => {
    const { io, output } = setup({
      versionsError:
        "An error occurred (AccessDenied) when calling the DescribeApplicationVersions operation: not authorized\n",
    });

    expect(await frontendStatus([], io)).toBe(0);

    expect(row(output, "Image")).toBe(
      "unknown: couldn't read version whunter-feature-0123abc: An error occurred (AccessDenied) when calling the DescribeApplicationVersions operation: not authorized",
    );
    expect(row(output, "Commit")).toBe("unknown");
    expect(row(output, "Client ID")).toBe("frontendclient");
  });

  test("an image commit in SHA-256 format is shown whole", async () => {
    const sha256 = "ab".repeat(32);
    const { io, output } = setup({
      versionDescription: `Docker image ${sha256} of whunter/feature`,
    });

    await frontendStatus([], io);

    expect(row(output, "Commit")).toBe(sha256);
    expect(row(output, "Image")).toBe(
      `${awsAccountId}.dkr.ecr.us-east-1.amazonaws.com/dlpnext:${sha256}`,
    );
  });

  test("an empty REP_TYPE serves the app's default, and says it is empty", async () => {
    const { io, output } = setup({ variables: { REP_TYPE: "" } });

    await frontendStatus([], io);

    expect(row(output, "Site (REP_TYPE)")).toBe(
      "federated (REP_TYPE is empty, so the app uses its default)",
    );
  });
});
