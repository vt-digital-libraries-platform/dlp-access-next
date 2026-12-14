import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./graphqlRequest", () => ({ graphqlRequest: vi.fn() }));

import { graphqlRequest } from "./graphqlRequest";
import { getCollectionDetails } from "./getCollectionDetails";

const request = vi.mocked(graphqlRequest);

const TOP_LEVEL = {
  id: "ba09dcae",
  custom_key: "ark:/53696/ci000001",
  title: "Christiansburg Institute Digital Archive",
  heirarchy_path: ["ba09dcae"],
  visibility: true,
  collection_category: "federated",
};

beforeEach(() => {
  vi.stubEnv("REP_TYPE", "federated");
});

afterEach(() => {
  request.mockReset();
  vi.unstubAllEnvs();
});

describe("getCollectionDetails", () => {
  it("finds the site's visible collection by its exact custom key with fulltextCollections", async () => {
    request.mockResolvedValue({ fulltextCollections: { items: [TOP_LEVEL] } });

    const details = await getCollectionDetails("ci000001");

    expect(details).toEqual({ collection: TOP_LEVEL, topLevel: TOP_LEVEL });
    const [query, variables] = request.mock.calls[0];
    expect(query).toMatch(/fulltextCollections\(/);
    expect(variables).toEqual({
      filter: {
        collection_category: { eq: "federated" },
        visibility: { eq: true },
        custom_key: { eq: "ark:/53696/ci000001" },
      },
      limit: 1,
    });
  });

  it("fetches a sub-collection's top-level parent with getCollection", async () => {
    const child = { ...TOP_LEVEL, id: "18c4105e", custom_key: "ark:/53696/ci000002", heirarchy_path: ["ba09dcae", "18c4105e"] };
    request
      .mockResolvedValueOnce({ fulltextCollections: { items: [child] } })
      .mockResolvedValueOnce({ getCollection: TOP_LEVEL });

    await expect(getCollectionDetails("ci000002")).resolves.toEqual({ collection: child, topLevel: TOP_LEVEL });
    expect(request.mock.calls[1][1]).toEqual({ id: "ba09dcae" });
  });

  it("returns null when no collection has that key", async () => {
    request.mockResolvedValue({ fulltextCollections: { items: [] } });

    await expect(getCollectionDetails("missing1")).resolves.toBeNull();
  });

  it("throws when the request fails, so the page shows an error rather than a 404", async () => {
    request.mockRejectedValue(new Error("AppSync request failed: HTTP 403 Forbidden"));

    await expect(getCollectionDetails("ci000001")).rejects.toThrow(/ci000001/);
  });
});
