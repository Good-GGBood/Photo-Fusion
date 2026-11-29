import { useCallback, useMemo, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import {
  ApiError,
  endpoints,
  type FusionPhotoTags,
  type FusionTagChoices,
  type FusionTagSelection,
} from "@librephotos/api-client";
import { useTranslation } from "react-i18next";
import { useDb, useReactiveQuery } from "@/db/provider";
import { currentFileScope, fusionFileClient } from "@/lib/fusionFileClient";
import { sameFileScope } from "@/mutations/files";
import {
  photoTagSnapshot,
  rememberPhotoTags,
  cachedTagChoices,
  rememberTagChoices,
  pendingTagSet,
  canEditQueuedTags,
  queuePhotoTags,
} from "@/mutations/tags";
import { useOnlineStatus } from "@/hooks/use-online-status";
import { notifyOutboxWrite } from "@/sync/triggers";
import { useAuthStore } from "@/stores/auth";

type Choice = FusionTagChoices["results"][number];
type Draft = {
  subject: string;
  base: FusionPhotoTags | null;
  selected: FusionTagSelection[];
};
function selectionKey(tag: FusionTagSelection) {
  return "id" in tag
    ? "id:" + tag.id + ":" + tag.incarnation
    : "name:" + tag.name;
}
export function useTagEditor(
  photoId: string,
  imageHash: string,
  reviewId?: number,
) {
  const { t } = useTranslation(),
    db = useDb(),
    online = useOnlineStatus();
  const [scope] = useState(currentFileScope);
  const client = useMemo(
    () => (scope ? fusionFileClient(scope) : null),
    [scope],
  );
  const subject = JSON.stringify([photoId, imageHash]);
  const [draft, setDraft] = useState<Draft | null>(null);
  if (draft && draft.subject !== subject) setDraft(null);
  const pendingState = useReactiveQuery(
    (d) => ({ photoId, value: pendingTagSet(d, photoId) }),
    [photoId],
    ["outbox"],
  );
  // A subscription still committing a new subject must never expose the old one.
  const pending =
    pendingState.photoId === photoId
      ? pendingState.value
      : pendingTagSet(db, photoId);
  const replacing =
    !!pending &&
    pending.row.id === reviewId &&
    ["failed", "conflict"].includes(pending.row.state);
  const [query, setQuery] = useState("");
  const [reload, setReload] = useState(0),
    [saving, setSaving] = useState(false);
  const [actionError, setError] = useState("");
  const message = useCallback(
    (err: unknown) => {
      const value =
        err instanceof ApiError
          ? (err.serverMessage ?? "fusion.tags.loadFailed")
          : err instanceof Error && err.message.startsWith("fusion.")
            ? err.message
            : "fusion.tags.loadFailed";
      return t(value, { defaultValue: value });
    },
    [t],
  );
  const sourceQuery = useQuery({
    queryKey: ["fusion-tag-editor-source", scope, photoId, online, reload],
    enabled: !!client && !!scope && online,
    queryFn: async ({ signal }) => {
      if (!client || !scope) throw new Error("fusion.files.connectionChanged");
      const snapshot = await endpoints.fetchFusionPhotoTags(
        client,
        photoId,
        signal,
      );
      if (!signal.aborted) rememberPhotoTags(db, scope, snapshot);
      return snapshot;
    },
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: "always",
    placeholderData: undefined,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const currentDraft = draft?.subject === subject ? draft : null;
  const base = currentDraft
    ? currentDraft.base
    : (sourceQuery.data ??
      (scope ? photoTagSnapshot(db, scope, photoId) : null));
  const selected = currentDraft
    ? currentDraft.selected
    : pending && sameFileScope(scope, pending.payload.scope)
      ? pending.payload.request.tags
      : (base?.tags ?? []);
  const choicesQuery = useInfiniteQuery({
    queryKey: [
      "fusion-tag-editor-choices",
      scope,
      photoId,
      query.trim(),
      online,
      reload,
    ],
    enabled: !!client && !!scope && online,
    queryFn: async ({ signal, pageParam }) => {
      if (!client || !scope) throw new Error("fusion.files.connectionChanged");
      const page = await endpoints.fetchFusionTagChoices(
        client,
        photoId,
        query.trim(),
        pageParam,
        signal,
      );
      if (!signal.aborted) rememberTagChoices(db, scope, photoId, page);
      return page;
    },
    initialPageParam: 0,
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: "always",
    placeholderData: undefined,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
  const pages = choicesQuery.data?.pages;
  const networkChoices = useMemo(
    () =>
      pages
        ? [
            ...new Map(
              pages.flatMap((page) => page.results).map((tag) => [tag.id, tag]),
            ).values(),
          ]
        : null,
    [pages],
  );
  const choices =
    networkChoices ??
    (scope
      ? cachedTagChoices(db, scope, photoId).filter((tag) =>
          tag.name
            .toLocaleLowerCase()
            .includes(query.trim().toLocaleLowerCase()),
        )
      : []);
  const next = online ? (pages?.at(-1)?.next_cursor ?? null) : null;
  const sourceLoading = sourceQuery.isFetching,
    choicesLoading = choicesQuery.isFetching;
  const fresh = online && sourceQuery.isSuccess && !sourceLoading;
  const denied =
    sourceQuery.error instanceof ApiError &&
    [401, 403, 404, 409].includes(sourceQuery.error.status);
  const error =
    actionError ||
    (sourceQuery.error ? message(sourceQuery.error) : "") ||
    (choicesQuery.error ? message(choicesQuery.error) : "");
  async function more() {
    if (!online || next === null || choicesLoading) return;
    await choicesQuery.fetchNextPage({ cancelRefetch: false });
  }
  function toggle(tag: FusionTagSelection) {
    setDraft((previous) => {
      const before =
        previous?.subject === subject ? previous : { subject, base, selected };
      return {
        ...before,
        selected: before.selected.some(
          (item) => selectionKey(item) === selectionKey(tag),
        )
          ? before.selected.filter(
              (item) => selectionKey(item) !== selectionKey(tag),
            )
          : [...before.selected, tag],
      };
    });
  }
  function choose(tag: Choice) {
    toggle({ id: tag.id, name: tag.name, incarnation: tag.incarnation });
  }
  function byName() {
    const name = query.trim();
    if (!name || selected.some((tag) => tag.name === name)) return;
    setDraft((previous) => {
      const before =
        previous?.subject === subject ? previous : { subject, base, selected };
      return { ...before, selected: [...before.selected, { name }] };
    });
    setQuery("");
  }
  const blocked = !scope
    ? "fusion.tags.refreshRequired"
    : pending && !sameFileScope(scope, pending.payload.scope)
      ? "fusion.files.connectionChanged"
      : pending && pending.payload.request.incarnation !== base?.incarnation
        ? "fusion.tags.photoChanged"
        : pending && !canEditQueuedTags(pending) && !replacing
          ? "fusion.tags.alreadyPending"
          : "";
  const canSave =
    !!base &&
    !sourceLoading &&
    !denied &&
    !blocked &&
    (!replacing || (online && fresh)) &&
    !saving;
  function save(): boolean {
    if (!canSave || !scope || !base) return false;
    setSaving(true);
    setError("");
    try {
      if (!sameFileScope(currentFileScope(), scope))
        throw new Error("fusion.files.connectionChanged");
      queuePhotoTags(
        db,
        scope,
        imageHash,
        base,
        selected,
        replacing ? reviewId : undefined,
      );
      notifyOutboxWrite({
        db,
        getUserId: () => useAuthStore.getState().userId,
      });
      return true;
    } catch (err) {
      setError(message(err));
      return false;
    } finally {
      setSaving(false);
    }
  }
  return {
    base,
    selected,
    query,
    setQuery,
    choices,
    next,
    sourceLoading,
    choicesLoading,
    online,
    error,
    blocked: blocked ? t(blocked) : "",
    canSave,
    replacing,
    save,
    choose,
    toggle,
    byName,
    more,
    refresh: () => {
      setError("");
      setReload((value) => value + 1);
    },
  };
}
