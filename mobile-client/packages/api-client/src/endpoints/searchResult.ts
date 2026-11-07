import { SearchPhotos, SemanticSearchPhotos, type SearchPhotosResult } from "../schemas/search";
import { parseResponse } from "../util/parse";

/** A preference can change on another device; the actual response owns its shape. */
export function parseSearchResult(response: unknown, semantic: boolean): SearchPhotosResult {
  const grouped = SearchPhotos.safeParse(response);
  if (!semantic && grouped.success) return fromGroups(grouped.data);
  const flat = SemanticSearchPhotos.safeParse(response);
  if (flat.success) return {
    photosFlat: flat.data.results,
    photosGroupedByDate: [],
    ...(flat.data.fusion_search ? { fusionSearch: flat.data.fusion_search } : {}),
  };
  return fromGroups(parseResponse(SearchPhotos, response, "search photos"));
}

function fromGroups(parsed: SearchPhotos): SearchPhotosResult {
  return {
    photosFlat: parsed.results.flatMap(group => group.items),
    photosGroupedByDate: parsed.results,
    ...(parsed.fusion_search ? { fusionSearch: parsed.fusion_search } : {}),
  };
}
