import { AwsClient } from "aws4fetch";
import { defaultProvider } from "@aws-sdk/credential-provider-node";

type GraphQLResponse<T> = { data?: T | null; errors?: { message: string }[] };

/** A list query's page of results */
export interface Connection<T> {
  items: (T | null)[] | null;
  nextToken: string | null;
}

type RequestOptions = {
  /** Another AppSync API's URL, called with `apiKey` instead of IAM (default: APPSYNC_API_URL) */
  endpoint?: string;
  /** That API's key; required with `endpoint` */
  apiKey?: string;
  /** Cache the response for this many seconds (default: not cached) */
  revalidate?: number;
};

// Resolves AWS credentials from the standard Node chain: env vars or shared config locally, the
// instance role on Elastic Beanstalk. Cached by the provider until they expire.
const getCredentials = defaultProvider();

/**
 * Sends a GraphQL query to an AppSync API and returns the response's `data`.
 * Throws if the request fails, the response isn't JSON, or the API returns errors.
 *
 * By default it calls the deploy's backend API at APPSYNC_API_URL (the Api stack's GraphQLApiUrl),
 * which allows IAM auth only, so the request is SigV4-signed with the server's AWS credentials.
 * With `endpoint` and `apiKey` it calls that API with its key instead (the rights-statements API).
 *
 * Settings are read from the server's environment when this runs. A page that would otherwise be
 * prerendered at build must call `connection()` first, or it keeps the build's values.
 * Server-side only.
 *
 * @param query GraphQL query text
 * @param variables Values for the query's $variables
 * @param options A different API to call, and how long to cache the response
 * @returns The response's `data`, typed as T
 */
export async function graphqlRequest<T>(
  query: string,
  variables: Record<string, unknown> = {},
  options: RequestOptions = {}
): Promise<T> {
  const init: RequestInit = {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, variables }),
    ...(options.revalidate !== undefined && { next: { revalidate: options.revalidate } }),
  };

  const response = options.endpoint
    ? await fetchWithApiKey(options.endpoint, options.apiKey, init)
    : await fetchSigned(init);

  // Read the body as text before parsing: a wrong URL, an IAM denial or a proxy can answer with
  // HTML or nothing, and the status is what matters.
  const body = await response.text();
  if (!response.ok) {
    const status = [response.status, response.statusText].filter(Boolean).join(" ");
    throw new Error(`AppSync request failed: HTTP ${status}: ${snippet(body)}`);
  }

  let result: GraphQLResponse<T>;
  try {
    result = JSON.parse(body) as GraphQLResponse<T>;
  } catch {
    throw new Error(`AppSync request failed: HTTP ${response.status} response is not JSON: ${snippet(body)}`);
  }
  if (result.errors?.length) {
    throw new Error(`AppSync request failed: ${result.errors.map((e) => e.message).join("; ")}`);
  }
  return result.data as T;
}

async function fetchSigned(init: RequestInit): Promise<Response> {
  const url = process.env.APPSYNC_API_URL;
  if (!url) {
    throw new Error(
      "APPSYNC_API_URL is not set. Set it to the GraphQLApiUrl output of the backend's Api stack."
    );
  }
  const credentials = await getCredentials();
  const client = new AwsClient({
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    sessionToken: credentials.sessionToken,
    region: process.env.AWS_REGION ?? "us-east-1",
    service: "appsync",
  });
  // Sign, then send with fetch: AwsClient.fetch would drop Next's `next` (caching) option and
  // retry failures up to 10 times, holding the page before its error shows.
  const signed = await client.sign(url, init);
  const { next } = init as RequestInit & { next?: unknown };
  return fetch(signed.url, {
    method: signed.method,
    headers: signed.headers,
    body: init.body,
    ...(next !== undefined && { next }),
  });
}

function fetchWithApiKey(endpoint: string, apiKey: string | undefined, init: RequestInit): Promise<Response> {
  if (!apiKey) throw new Error(`No API key given for the AppSync API at ${endpoint}`);
  return fetch(endpoint, { ...init, headers: { ...init.headers, "x-api-key": apiKey } });
}

const SNIPPET_LENGTH = 200;

function snippet(body: string): string {
  const text = body.replace(/\s+/g, " ").trim();
  if (!text) return "(empty body)";
  return text.length > SNIPPET_LENGTH ? `${text.slice(0, SNIPPET_LENGTH)}…` : text;
}
