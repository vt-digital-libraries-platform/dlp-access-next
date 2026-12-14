import { execFileSync } from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { spawnRunner } from "../lib/command-runner";
import { writeSourceBundle } from "../lib/frontend/deploy";
import { extractCommit } from "../lib/frontend/image";

const repo = path.resolve(__dirname, "../..");
const run = spawnRunner({ region: "us-east-1" });
const imageUri =
  "123456789012.dkr.ecr.us-east-1.amazonaws.com/dlpnext:0123456789abcdef0123456789abcdef01234567";

/**
 * A commit of the working tree as it would be committed, plus `extraPaths` as
 * empty files, using the `.gitattributes` of that tree. A temporary index
 * keeps the staging area untouched, and no ref points at the commit; the
 * objects it writes are left in the object store for gc.
 */
function workingTreeCommit(dir: string, extraPaths: string[]): string {
  const env = {
    ...process.env,
    GIT_INDEX_FILE: path.join(dir, "index"),
    GIT_AUTHOR_NAME: "test",
    GIT_AUTHOR_EMAIL: "test@example.com",
    GIT_COMMITTER_NAME: "test",
    GIT_COMMITTER_EMAIL: "test@example.com",
  };
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, env, encoding: "utf8" }).trim();
  git("read-tree", "HEAD");
  git("add", "--all");
  const emptyBlob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
    cwd: repo,
    input: "",
    encoding: "utf8",
  }).trim();
  for (const extra of extraPaths) {
    git("update-index", "--add", "--cacheinfo", `100644,${emptyBlob},${extra}`);
  }
  return git("commit-tree", git("write-tree"), "-m", "source bundle test");
}

/** Every file under `dir`, as paths relative to it. */
function filesUnder(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[]).filter(
    (entry) => fs.statSync(path.join(dir, entry)).isFile(),
  );
}

const excluded = [
  ".github/workflows/deploy.yaml",
  ".claude/settings.json",
  ".scratch/notes.txt",
  ".elasticbeanstalk/config.yml",
  "infra/lib/app.ts",
  "docs/infra/eb-frontend-spec.md",
  "README.md",
  "src/app/nested/NOTES.md",
  ".env",
  ".env.production",
  "src/.env.local",
];
const kept = [
  "package.json",
  "package-lock.json",
  "next.config.ts",
  "src/app/page.tsx",
  "public/robots.txt",
  // Only the root directories are excluded, not same-named ones inside the app.
  "src/app/docs/page.tsx",
  "src/lib/infra/client.ts",
];

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dlpnext-bundle-"));
const commit = workingTreeCommit(tmp, [...excluded, ...kept]);
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("image build context", () => {
  const context = path.join(tmp, "context");
  extractCommit(commit, context, tmp, run);
  const files = filesUnder(context);

  test.each(excluded)("leaves out %s", (file) => {
    expect(files).not.toContain(file);
  });

  test.each(kept)("has %s", (file) => {
    expect(files).toContain(file);
  });

  test("has the Dockerfile and its .dockerignore, and the archive is removed", () => {
    expect(files).toEqual(
      expect.arrayContaining([
        "Dockerfile",
        ".dockerignore",
        "src/app/layout.tsx",
      ]),
    );
    expect(fs.existsSync(path.join(tmp, "source.tar"))).toBe(false);
  });
});

describe("source bundle", () => {
  const bundle = path.join(tmp, "bundle.zip");
  writeSourceBundle({ commit, uri: imageUri }, bundle, tmp, run);
  const unzip = (...args: string[]) =>
    execFileSync("unzip", [...args], { encoding: "utf8" });

  test("is the bundle: there is no .ebignore, and no platform hook builds the app", () => {
    expect(fs.existsSync(path.join(repo, ".ebignore"))).toBe(false);
    expect(fs.existsSync(path.join(repo, ".platform", "hooks"))).toBe(false);
  });

  test("holds Dockerrun.aws.json, .ebextensions and .platform/nginx, and nothing else", () => {
    const entries = unzip("-Z1", bundle)
      .split("\n")
      .filter((entry) => entry && !entry.endsWith("/"));
    const committed = (dir: string) =>
      filesUnder(path.join(repo, dir)).map((file) => `${dir}/${file}`);
    expect(entries.sort()).toEqual(
      [
        "Dockerrun.aws.json",
        ...committed(".ebextensions"),
        ...committed(".platform/nginx"),
      ].sort(),
    );
    expect(entries).toContain(
      ".platform/nginx/conf.d/elasticbeanstalk/https-redirect.conf",
    );
    expect(entries).toContain(".ebextensions/options.config");
  });

  test("Dockerrun.aws.json runs the image on the container's port 3000", () => {
    expect(JSON.parse(unzip("-p", bundle, "Dockerrun.aws.json"))).toEqual({
      AWSEBDockerrunVersion: "1",
      Image: { Name: imageUri, Update: "true" },
      Ports: [{ ContainerPort: 3000 }],
    });
  });

  test("leaves only the bundle behind in the work dir", () => {
    expect(fs.existsSync(path.join(tmp, "Dockerrun.aws.json"))).toBe(false);
  });
});
