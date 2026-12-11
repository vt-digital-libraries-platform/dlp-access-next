import { spawnSync } from "child_process";
import { REPO_ROOT } from "./paths";

/** The command-line tools the deploy tooling drives. */
export type Executable = "aws" | "docker" | "git" | "tar";

/** One command as the caller issued it, before the runner adds region, profile or output flags. */
export interface Command {
  readonly executable: Executable;
  readonly args: readonly string[];
}

/** How a command's input and output are handled. */
export interface RunOptions {
  /** Written to the command's stdin, e.g. a password, so it is never an argument. */
  readonly input?: string;
  /**
   * Shows the command's output to the user as it runs, e.g. a long build,
   * instead of returning it: the runner returns an empty string.
   */
  readonly stream?: boolean;
}

/**
 * Runs a command and returns its stdout. Tests replace it with a fake, so
 * everything outside the process goes through it.
 *
 * Throws `CommandError` when the command exits non-zero; throws the spawn
 * error itself when the executable can't be started at all, e.g. one that
 * isn't installed (code ENOENT).
 */
export type CommandRunner = (
  executable: Executable,
  args: readonly string[],
  options?: RunOptions,
) => string;

/**
 * A command that ran and exited non-zero. The message is its stderr, or for
 * a streamed command, whose stderr the user has already seen, its exit status.
 */
export class CommandError extends Error {
  constructor(
    readonly executable: Executable,
    readonly status: number | null,
    stderr: string,
  ) {
    super(stderr || `${executable} exited with ${status}`);
  }
}

/** Runs an `aws` command and parses its JSON output. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- untyped JSON from the CLI
export function awsJson(run: CommandRunner, args: readonly string[]): any {
  return JSON.parse(run("aws", args));
}

export interface RunnerOptions {
  /** Passed to every `aws` command. */
  readonly region: string;
  /** Passed to every `aws` command, when set. */
  readonly profile?: string;
}

/**
 * The real runner. `aws` gets the region and profile, and prints JSON. `git`
 * runs at the root of the repo, where the app lives; the others run in the
 * current directory, and are given absolute paths.
 */
export function spawnRunner({ region, profile }: RunnerOptions): CommandRunner {
  const extraArgs: Record<Executable, string[]> = {
    aws: [
      "--region",
      region,
      ...(profile ? ["--profile", profile] : []),
      "--output",
      "json",
    ],
    docker: [],
    git: [],
    tar: [],
  };
  return (executable, args, { input, stream = false } = {}) => {
    const result = spawnSync(executable, [...args, ...extraArgs[executable]], {
      cwd: executable === "git" ? REPO_ROOT : undefined,
      encoding: "utf8",
      input,
      stdio: ["pipe", stream ? "inherit" : "pipe", stream ? "inherit" : "pipe"],
    });
    if (result.error) {
      throw result.error;
    }
    if (result.status !== 0) {
      throw new CommandError(executable, result.status, result.stderr ?? "");
    }
    return result.stdout ?? "";
  };
}
