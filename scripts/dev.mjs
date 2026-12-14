// Starts `next dev` against a backend: APPSYNC_API_URL from that backend's SSM parameter, and the
// other APIs' settings from the account's AWS Secrets Manager secret. Requests to the backend are
// signed with your own AWS credentials.
// Usage: npm run dev:aws [-- <backend env>]   (default backend: dev; needs the AWS CLI, logged in
// to the dlp account)
import { execFileSync, spawn } from "node:child_process";

const SECRET_ID = "dlpnext/app-settings";
const backendEnv = process.argv[2] ?? "dev";
const apiUrlParameter = `/dlp-access-next/${backendEnv}/graphql-api-url`;

/** Runs the AWS CLI and returns its trimmed output; exits with `failure` if it fails. */
function aws(args, failure) {
  try {
    return execFileSync("aws", [...args, "--output", "text"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
    }).trim();
  } catch {
    console.error(`${failure} Check you're logged in to AWS (aws sts get-caller-identity) and try again.`);
    process.exit(1);
  }
}

const apiUrl = aws(
  ["ssm", "get-parameter", "--name", apiUrlParameter, "--query", "Parameter.Value"],
  `Couldn't read ${apiUrlParameter}. Is "${backendEnv}" a deployed backend?`
);

let secrets;
const secretString = aws(
  ["secretsmanager", "get-secret-value", "--secret-id", SECRET_ID, "--query", "SecretString"],
  `Couldn't read ${SECRET_ID}.`
);
try {
  secrets = JSON.parse(secretString);
} catch {
  console.error(`${SECRET_ID} isn't a JSON object.`);
  process.exit(1);
}

console.log(`Reading the ${backendEnv} backend's API: ${apiUrl}`);
const dev = spawn("npx", ["next", "dev"], {
  stdio: "inherit",
  env: { ...process.env, ...secrets, APPSYNC_API_URL: apiUrl },
  shell: process.platform === "win32",
});
dev.on("exit", (code) => process.exit(code ?? 0));
