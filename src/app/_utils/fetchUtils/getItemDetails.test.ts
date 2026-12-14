import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./graphqlRequest", () => ({ graphqlRequest: vi.fn() }));

import { graphqlRequest } from "./graphqlRequest";
import { getItemDetails } from "./getItemDetails";

const request = vi.mocked(graphqlRequest);

const ITEM = {
  id: "c84941b7",
  custom_key: "ark:/53696/61aa0714",
  title: "Topical Outline for Philadelphia Speech, undated",
  parent_collection: null,
};

beforeEach(() => {
  vi.stubEnv("REP_TYPE", "federated");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  request.mockReset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("getItemDetails", () => {
  it("finds the site's visible item by its exact custom key with fulltextArchives", async () => {
    request.mockResolvedValue({ fulltextArchives: { items: [ITEM] } });

    const details = await getItemDetails("61aa0714");

    expect(details).toEqual({ item: ITEM, collection: null, topLevel: null });
    const [query, variables] = request.mock.calls[0];
    expect(query).toMatch(/fulltextArchives\(/);
    expect(variables).toEqual({
      filter: {
        item_category: { eq: "federated" },
        visibility: { eq: true },
        custom_key: { eq: "ark:/53696/61aa0714" },
      },
      limit: 1,
    });
  });

  it("returns null when no item has that key", async () => {
    request.mockResolvedValue({ fulltextArchives: { items: [] } });

    await expect(getItemDetails("missing1")).resolves.toBeNull();
  });

  it("throws when the request fails, so the page shows an error rather than a 404", async () => {
    request.mockRejectedValue(new Error("AppSync request failed: HTTP 403 Forbidden"));

    await expect(getItemDetails("61aa0714")).rejects.toThrow(/61aa0714/);
  });
});
