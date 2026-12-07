import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./graphqlRequest", () => ({ graphqlRequest: vi.fn() }));

import { graphqlRequest } from "./graphqlRequest";
import { getCollectionMap } from "./getCollectionMap";
import type { CollectionDetails } from "./getCollectionDetails";

const request = vi.mocked(graphqlRequest);

const TOP = "ba09dcae";
const topLevel = {
  id: TOP,
  title: "Christiansburg Institute Digital Archive",
  custom_key: "ark:/53696/top",
  heirarchy_path: [TOP],
} as CollectionDetails;

/** A search result: a collection under `path` (ancestors first, ending with its own id) */
function result(id: string, title: string, path: string[]) {
  return {
    id,
    title,
    custom_key: `ark:/53696/${id}`,
    heirarchy_path: path,
    parent_collection: path.length > 1 ? [path[path.length - 2]] : null,
  };
}

beforeEach(() => {
  vi.stubEnv("REP_TYPE", "federated");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  request.mockReset();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("getCollectionMap", () => {
  it("searches the site's visible collections whose heirarchy_path holds the top-level id", async () => {
    request.mockResolvedValue({ fulltextCollections: { items: [] } });

    await getCollectionMap(topLevel);

    const [query, variables] = request.mock.calls[0];
    expect(query).toMatch(/fulltextCollections\(/);
    expect(variables).toEqual({
      filter: {
        heirarchy_path: { eq: TOP },
        collection_category: { eq: "federated" },
        visibility: { eq: true },
      },
      limit: 1000,
    });
  });

  it("nests each sub-collection under its parent, sorted, with the top-level collection as the root", async () => {
    request.mockResolvedValue({
      fulltextCollections: {
        items: [
          result(TOP, "Christiansburg Institute Digital Archive", [TOP]),
          result("box2", "Box 2", [TOP, "papers", "box2"]),
          result("papers", "Edwards Family Papers", [TOP, "papers"]),
          result("annuals", "School Annuals", [TOP, "annuals"]),
          result("box10", "Box 10", [TOP, "papers", "box10"]),
          result("banks", "John F. Banks", [TOP, "banks"]),
        ],
      },
    });

    const map = await getCollectionMap(topLevel);

    expect(map).toEqual({
      id: TOP,
      name: "Christiansburg Institute Digital Archive",
      custom_key: "ark:/53696/top",
      children: [
        {
          id: "papers",
          name: "Edwards Family Papers",
          custom_key: "ark:/53696/papers",
          children: [
            { id: "box2", name: "Box 2", custom_key: "ark:/53696/box2", children: [] },
            { id: "box10", name: "Box 10", custom_key: "ark:/53696/box10", children: [] },
          ],
        },
        { id: "banks", name: "John F. Banks", custom_key: "ark:/53696/banks", children: [] },
        { id: "annuals", name: "School Annuals", custom_key: "ark:/53696/annuals", children: [] },
      ],
    });
  });

  it("leaves out a collection whose parent isn't in the results (hidden or another site's)", async () => {
    request.mockResolvedValue({
      fulltextCollections: { items: [result("box1", "Box 1", [TOP, "hidden", "box1"])] },
    });

    await expect(getCollectionMap(topLevel)).resolves.toMatchObject({ id: TOP, children: [] });
  });

  it("returns null when the top-level collection is hidden", async () => {
    await expect(getCollectionMap(null)).resolves.toBeNull();
    expect(request).not.toHaveBeenCalled();
  });

  it("returns null when the search fails, so the page still shows without the tree", async () => {
    request.mockRejectedValue(new Error("AppSync request failed"));

    await expect(getCollectionMap(topLevel)).resolves.toBeNull();
  });
});
