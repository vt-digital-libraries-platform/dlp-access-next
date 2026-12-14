import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@aws-sdk/credential-provider-node", () => ({
  defaultProvider: () => async () => ({
    accessKeyId: "AKIDEXAMPLE",
    secretAccessKey: "secret",
    sessionToken: "token",
  }),
}));

import { graphqlRequest } from "./graphqlRequest";

const fetchMock = vi.fn<typeof fetch>();

function jsonResponse(body: unknown, init: ResponseInit = {}) {
  return new Response(JSON.stringify(body), { status: 200, ...init });
}

/** The URL and headers of the one request fetch was called with */
function sentRequest() {
  const [input, init] = fetchMock.mock.calls[0];
  const request = input instanceof Request ? input : new Request(input, init);
  return { url: request.url, headers: request.headers };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("APPSYNC_API_URL", "https://backend.example/graphql");
  vi.stubEnv("AWS_REGION", "us-east-1");
});

afterEach(() => {
  fetchMock.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("graphqlRequest", () => {
  it("sends the query to APPSYNC_API_URL, SigV4-signed for AppSync, and returns its data", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { ok: true } }));

    const data = await graphqlRequest<{ ok: boolean }>("query { ok }");

    expect(data).toEqual({ ok: true });
    const { url, headers } = sentRequest();
    expect(url).toBe("https://backend.example/graphql");
    expect(headers.get("authorization")).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/appsync\/aws4_request/
    );
    expect(headers.get("x-amz-security-token")).toBe("token");
    expect(headers.get("x-api-key")).toBeNull();
  });

  it("caches a signed response when asked", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { ok: true } }));

    await graphqlRequest("query { ok }", {}, { revalidate: 60 });

    expect(fetchMock.mock.calls[0][1]).toMatchObject({ next: { revalidate: 60 } });
    expect(sentRequest().headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 /);
  });

  it("doesn't retry a failed signed request, so the error page appears without delay", async () => {
    fetchMock.mockResolvedValue(new Response("Service Unavailable", { status: 503 }));

    await expect(graphqlRequest("query { ok }")).rejects.toThrow(/HTTP 503/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("calls another API with its key, unsigned, and caches the response when asked", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { ok: true } }));

    await graphqlRequest("query { ok }", {}, {
      endpoint: "https://rights.example/graphql",
      apiKey: "da2-rights",
      revalidate: 60,
    });

    const { url, headers } = sentRequest();
    expect(url).toBe("https://rights.example/graphql");
    expect(headers.get("x-api-key")).toBe("da2-rights");
    expect(headers.get("authorization")).toBeNull();
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ next: { revalidate: 60 } });
  });

  it("reads APPSYNC_API_URL when each request runs, not when the module loads", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: {} }));
    vi.stubEnv("APPSYNC_API_URL", "https://other-backend.example/graphql");

    await graphqlRequest("query { ok }");

    expect(sentRequest().url).toBe("https://other-backend.example/graphql");
  });

  it("throws, naming the setting, when APPSYNC_API_URL isn't set", async () => {
    vi.stubEnv("APPSYNC_API_URL", "");

    await expect(graphqlRequest("query { ok }")).rejects.toThrow(/APPSYNC_API_URL is not set/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("throws the API's error messages", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ data: null, errors: [{ message: "Unsupported element" }, { message: "Bad filter" }] })
    );

    await expect(graphqlRequest("query { ok }")).rejects.toThrow(
      "AppSync request failed: Unsupported element; Bad filter"
    );
  });

  it("throws with the status and the start of the body when the request is refused", async () => {
    fetchMock.mockResolvedValue(
      new Response('{"errors":[{"errorType":"UnauthorizedException"}]}', { status: 401, statusText: "Unauthorized" })
    );

    await expect(graphqlRequest("query { ok }")).rejects.toThrow(
      'AppSync request failed: HTTP 401 Unauthorized: {"errors":[{"errorType":"UnauthorizedException"}]}'
    );
  });

  it("throws when the response isn't JSON", async () => {
    fetchMock.mockResolvedValue(new Response("<html>Bad Gateway</html>", { status: 200 }));

    await expect(graphqlRequest("query { ok }")).rejects.toThrow(
      "AppSync request failed: HTTP 200 response is not JSON: <html>Bad Gateway</html>"
    );
  });
});
