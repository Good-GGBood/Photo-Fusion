import type { ApiClient } from "../transport/types";
import { FusionPerson, FusionPersonPhotosPage } from "../schemas/fusionPeople";
import { buildQuery, parseResponse } from "../util/parse";

export async function fetchFusionPerson(client: ApiClient, id: number): Promise<FusionPerson> {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("Invalid person id");
  const value = await client.get<unknown>(`/persons/${id}/`);
  const person = parseResponse(FusionPerson, value, "native person");
  if (person.id !== id) throw new Error("The result belongs to a different person");
  return person;
}

export async function fetchFusionPersonPhotos(client: ApiClient, id: number, cursor: string | null = null, signal?: AbortSignal): Promise<FusionPersonPhotosPage> {
  if (!Number.isSafeInteger(id) || id <= 0 || (cursor !== null && (!cursor || cursor.length > 4096))) throw new Error("Invalid person photo page");
  const value = await client.request<unknown>(`/persons/${id}/photos/${buildQuery({ cursor: cursor ?? undefined, page_size: 100 })}`, { signal });
  const page = parseResponse(FusionPersonPhotosPage, value, "native person photos");
  if (page.person.id !== id) throw new Error("The photo page belongs to a different person");
  return page;
}
