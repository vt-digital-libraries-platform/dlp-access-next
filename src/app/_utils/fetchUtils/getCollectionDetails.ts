import { graphqlRequest } from "./graphqlRequest";
import { getRepType } from "./repType";

const COLLECTION_FIELDS = /* GraphQL */ `
  id
  identifier
  custom_key
  title
  description
  thumbnail_path
  creator
  create_date
  start_date
  end_date
  display_date
  subject
  language
  location
  rights
  rights_holder
  bibliographic_citation
  heirarchy_path
  parent_collection
  visibility
  collection_category
`;

const COLLECTION_BY_CUSTOM_KEY = /* GraphQL */ `
  query CollectionByCustomKey($filter: SearchableCollectionFilterInput, $limit: Int) {
    fulltextCollections(filter: $filter, limit: $limit) {
      items { ${COLLECTION_FIELDS} }
    }
  }
`;

const GET_COLLECTION = /* GraphQL */ `
  query GetCollection($id: ID!) {
    getCollection(id: $id) { ${COLLECTION_FIELDS} }
  }
`;

export type CollectionDetails = {
  id: string;
  identifier: string;
  custom_key: string | null;
  title: string;
  description: string[] | null;
  thumbnail_path: string | null;
  creator: string[] | null;
  create_date: string | null;
  start_date: string | null;
  end_date: string | null;
  display_date: string[] | null;
  subject: string[] | null;
  language: string[] | null;
  location: string[] | null;
  rights: string[] | null;
  rights_holder: string[] | null;
  bibliographic_citation: string[] | null;
  heirarchy_path: string[] | null;
  parent_collection: string[] | null;
  visibility: boolean | null;
  collection_category: string | null;
};

export type CollectionWithParent = {
  collection: CollectionDetails;
  topLevel: CollectionDetails | null;
};

const ARK_PREFIX = "ark:/53696/";

/**
 * Accepts a URL slug or a full ARK and returns the full custom_key, e.g.
 * "6997b595", "ark%3A%2F53696%2F6997b595" and "ark:/53696/6997b595" all give "ark:/53696/6997b595".
 */
export function toCustomKey(key: string): string {
  const decoded = decodeURIComponent(key).trim();
  return decoded.startsWith("ark:/") ? decoded : `${ARK_PREFIX}${decoded}`;
}

/**
 * The reverse of toCustomKey: returns the short URL slug for a custom key, e.g.
 * "ark:/53696/6997b595" gives "6997b595".
 */
export function toSlug(customKey: string | null): string {
  return (customKey ?? "").replace(ARK_PREFIX, "");
}

/**
 * Fetches one visible collection of this site by its database ID. getCollection can't filter,
 * so the visibility and site checks happen here.
 *
 * @returns The collection, or null if it doesn't exist, is hidden, or belongs to another site
 */
export async function getCollectionById(id: string): Promise<CollectionDetails | null> {
  const data = await graphqlRequest<{ getCollection: CollectionDetails | null }>(GET_COLLECTION, { id });
  const collection = data.getCollection;
  if (!collection?.visibility || collection.collection_category?.toLowerCase() !== getRepType()) return null;
  return collection;
}

/**
 * Returns a collection's top-level ancestor (heirarchy_path[0]), or the collection itself if
 * it's already top-level, like dlp-access's getTopLevelParentForCollection.
 * Returns null if the top-level ancestor is hidden or belongs to another site.
 */
export async function getTopLevelParent(collection: CollectionDetails): Promise<CollectionDetails | null> {
  const topLevelId = collection.heirarchy_path?.[0];
  if (!topLevelId || topLevelId === collection.id) return collection;
  return getCollectionById(topLevelId);
}

/**
 * Fetches a visible collection of this site by its custom key, plus its top-level parent,
 * like dlp-access's getCollectionFromCustomKey + getTopLevelParentForCollection.
 *
 * @param customKey The collection's custom key: a slug ("6997b595") or full ARK
 * @returns The collection and its top-level parent (itself if top-level), or null if not found
 * @throws If a request fails, so the page shows the error page rather than a 404
 */
export async function getCollectionDetails(customKey: string): Promise<CollectionWithParent | null> {
  if (!customKey?.trim()) return null;

  try {
    const data = await graphqlRequest<{ fulltextCollections: { items: CollectionDetails[] } }>(
      COLLECTION_BY_CUSTOM_KEY,
      {
        filter: {
          collection_category: { eq: getRepType() },
          visibility: { eq: true },
          custom_key: { eq: toCustomKey(customKey) },
        },
        limit: 1,
      }
    );
    const collection = data.fulltextCollections.items[0];
    if (!collection) return null;

    return { collection, topLevel: await getTopLevelParent(collection) };
  } catch (error) {
    throw new Error(`Couldn't fetch collection ${customKey}`, { cause: error });
  }
}
