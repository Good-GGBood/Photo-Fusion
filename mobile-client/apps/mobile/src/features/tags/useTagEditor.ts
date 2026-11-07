import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
function selectionKey(tag: FusionTagSelection) {
  return "id" in tag ? `id:${tag.id}:${tag.incarnation}` : `name:${tag.name}`;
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
  const [base, setBase] = useState<FusionPhotoTags | null>(() =>
    scope ? photoTagSnapshot(db, scope, photoId) : null,
  );
  const [selected, setSelected] = useState<FusionTagSelection[]>(() => {
    const pending = pendingTagSet(db, photoId);
    return pending && sameFileScope(scope, pending.payload.scope)
      ? pending.payload.request.tags
      : (base?.tags ?? []);
  });
  const pending = useReactiveQuery(
    (d) => pendingTagSet(d, photoId),
    [photoId],
    ["outbox"],
  );
  const replacing =
    !!pending &&
    pending.row.id === reviewId &&
    ["failed", "conflict"].includes(pending.row.state);
  const [query, setQuery] = useState(""),
    [choices, setChoices] = useState<Choice[]>([]),
    [next, setNext] = useState<number | null>(null);
  const [sourceLoading, setSourceLoading] = useState(online),
    [choicesLoading, setChoicesLoading] = useState(false);
  const [fresh, setFresh] = useState(false),
    [denied, setDenied] = useState(false),
    [error, setError] = useState("");
  const [reload, setReload] = useState(0),
    [saving, setSaving] = useState(false);
  const dirty = useRef(false),
    alive = useRef(true),
    choicesGeneration = useRef(0),
    pageController = useRef<AbortController | null>(null);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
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
  useEffect(() => {
    if (!client || !scope || !online) {
      setSourceLoading(false);
      setFresh(false);
      return;
    }
    const controller = new AbortController();
    setSourceLoading(true);
    setFresh(false);
    void endpoints
      .fetchFusionPhotoTags(client, photoId, controller.signal)
      .then((snapshot) => {
        if (controller.signal.aborted) return;
        rememberPhotoTags(db, scope, snapshot);
        setFresh(true);
        setDenied(false);
        setError("");
        if (!dirty.current) {
          setBase(snapshot);
          const saved = pendingTagSet(db, photoId);
          setSelected(
            saved && sameFileScope(scope, saved.payload.scope)
              ? saved.payload.request.tags
              : snapshot.tags,
          );
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(message(err));
          setDenied(
            err instanceof ApiError &&
              [401, 403, 404, 409].includes(err.status),
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSourceLoading(false);
      });
    return () => controller.abort();
  }, [client, db, scope, photoId, online, reload, message]);
  useEffect(() => {
    const generation = ++choicesGeneration.current;
    pageController.current?.abort();
    if (!scope) return;
    const local = cachedTagChoices(db, scope, photoId).filter((tag) =>
      tag.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
    );
    setChoices(local);
    setNext(null);
    if (!client || !online) {
      setChoicesLoading(false);
      return;
    }
    const controller = new AbortController();
    setChoicesLoading(true);
    void endpoints
      .fetchFusionTagChoices(
        client,
        photoId,
        query.trim(),
        0,
        controller.signal,
      )
      .then((page) => {
        if (!controller.signal.aborted) {
          rememberTagChoices(db, scope, photoId, page);
          setChoices(page.results);
          setNext(page.next_cursor);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(message(err));
      })
      .finally(() => {
        if (!controller.signal.aborted) setChoicesLoading(false);
      });
    return () => {
      controller.abort();
      if (choicesGeneration.current === generation) {
        ++choicesGeneration.current;
        pageController.current?.abort();
      }
    };
  }, [client, db, scope, photoId, online, query, message, reload]);
  async function more() {
    if (!client || !scope || !online || next === null || choicesLoading) return;
    const generation = choicesGeneration.current,
      controller = new AbortController();
    pageController.current = controller;
    setChoicesLoading(true);
    try {
      const page = await endpoints.fetchFusionTagChoices(
        client,
        photoId,
        query.trim(),
        next,
        controller.signal,
      );
      if (
        !alive.current ||
        controller.signal.aborted ||
        choicesGeneration.current !== generation
      )
        return;
      rememberTagChoices(db, scope, photoId, page);
      setChoices((previous) => [
        ...new Map(
          [...previous, ...page.results].map((tag) => [tag.id, tag]),
        ).values(),
      ]);
      setNext(page.next_cursor);
    } catch (err) {
      if (
        alive.current &&
        !controller.signal.aborted &&
        choicesGeneration.current === generation
      )
        setError(message(err));
    } finally {
      if (
        alive.current &&
        !controller.signal.aborted &&
        choicesGeneration.current === generation
      )
        setChoicesLoading(false);
    }
  }
  function toggle(tag: FusionTagSelection) {
    dirty.current = true;
    setSelected((previous) =>
      previous.some((item) => selectionKey(item) === selectionKey(tag))
        ? previous.filter((item) => selectionKey(item) !== selectionKey(tag))
        : [...previous, tag],
    );
  }
  function choose(tag: Choice) {
    toggle({ id: tag.id, name: tag.name, incarnation: tag.incarnation });
  }
  function byName() {
    const name = query.trim();
    if (!name || selected.some((tag) => tag.name === name)) return;
    dirty.current = true;
    setSelected((previous) => [...previous, { name }]);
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
    refresh: () => setReload((value) => value + 1),
  };
}
