import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("./graphqlRequest", () => ({ graphqlRequest: vi.fn() }));

import { graphqlRequest } from "./graphqlRequest";
import { getCollectionItems } from "./getCollectionItems";

const request = vi.mocked(graphqlRequest);

afterEach(() => {
  request.mockReset();
  vi.restoreAllMocks();
});

describe("getCollectionItems", () => {
  it("pages through a collection's visible items with fulltextArchives, sorted by one field", async () => {
    const page = { items: [{ id: "c84941b7", title: "Topical Outline" }], total: 360, nextToken: "t2" };
    request.mockResolvedValue({ fulltextArchives: page });

    const result = await getCollectionItems("ba09dcae", {
      limit: 20,
      sort: { field: "start_date", direction: "desc" },
      nextToken: "t1",
    });

    expect(result).toEqual(page);
    const [query, variables] = request.mock.calls[0];
    expect(query).toMatch(/fulltextArchives\(/);
    expect(query).toMatch(/\$sort: SearchableArchiveSortInput\b/);
    expect(variables).toEqual({
      parent_id: "ba09dcae",
      limit: 20,
      sort: { field: "start_date", direction: "desc" },
      nextToken: "t1",
    });
  });

  it("returns an empty page when the search fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    request.mockRejectedValue(new Error("AppSync request failed"));

    await expect(getCollectionItems("ba09dcae")).resolves.toEqual({ items: [], total: 0, nextToken: null });
  });
});
