import { graphqlRequest } from "./graphqlRequest";
import { getRepType } from "./repType";
import type { CollectionDetails } from "./getCollectionDetails";

const COLLECTIONS_UNDER = /* GraphQL */ `
  query CollectionsUnder($filter: SearchableCollectionFilterInput, $limit: Int) {
    fulltextCollections(filter: $filter, limit: $limit) {
      items {
        id
        title
        custom_key
        heirarchy_path
      }
    }
  }
`;

type TreeEntry = Pick<CollectionDetails, "id" | "title" | "custom_key" | "heirarchy_path">;

export type CollectionMapNode = {
  id: string;
  name: string;
  custom_key: string;
  children?: CollectionMapNode[];
};

/**
 * Sorts each level's children by their trailing number when both names end in one, otherwise by
 * name, like dlp-access's useLoadMap.
 */
function sortTree(node: CollectionMapNode): CollectionMapNode {
  const children = node.children?.map(sortTree).sort((a, b) => {
    const aNum = parseInt(a.name.split(" ").pop() ?? "");
    const bNum = parseInt(b.name.split(" ").pop() ?? "");
    if (!isNaN(aNum) && !isNaN(bNum)) return aNum > bNum ? 1 : -1;
    return a.name.toUpperCase() > b.name.toUpperCase() ? 1 : -1;
  });
  return { ...node, children };
}

/**
 * Builds the "Collection organization" tree of a top-level collection: every visible collection of
 * this site whose heirarchy_path holds the top-level id, each nested under its parent (the
 * next-to-last heirarchy_path entry), sorted like dlp-access's useLoadMap. One search per call.
 * A collection whose parent isn't in the results (hidden, or another site's) is left out with its
 * own sub-collections.
 *
 * @param topLevel The top-level collection (the collection itself if it's top-level), or null if
 * that's hidden
 * @returns The sorted tree rooted at the top-level collection, or null if it's hidden or the search
 * fails
 */
export async function getCollectionMap(topLevel: CollectionDetails | null): Promise<CollectionMapNode | null> {
  if (!topLevel) return null;
  try {
    const data = await graphqlRequest<{ fulltextCollections: { items: TreeEntry[] } }>(COLLECTIONS_UNDER, {
      filter: {
        heirarchy_path: { eq: topLevel.id },
        collection_category: { eq: getRepType() },
        visibility: { eq: true },
      },
      limit: 1000,
    });
    return sortTree(buildTree(topLevel, data.fulltextCollections.items));
  } catch (error) {
    console.error(`Error fetching collection tree under: ${topLevel.id}`, error);
    return null;
  }
}

/** Nests each entry under the next-to-last id of its heirarchy_path, starting from the top level. */
function buildTree(topLevel: CollectionDetails, entries: TreeEntry[]): CollectionMapNode {
  const toNode = (c: TreeEntry): CollectionMapNode => ({
    id: c.id,
    name: c.title,
    custom_key: c.custom_key ?? "",
    children: [],
  });
  const root = toNode(topLevel);
  const nodes = new Map<string, CollectionMapNode>([[root.id, root]]);
  const below = entries.filter((entry) => entry.id !== root.id).map((entry) => ({ entry, node: toNode(entry) }));
  for (const { node } of below) nodes.set(node.id, node);
  for (const { entry, node } of below) {
    const path = entry.heirarchy_path ?? [];
    nodes.get(path[path.length - 2])?.children?.push(node);
  }
  return root;
}
