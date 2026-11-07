import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { ApiError } from "@librephotos/api-client";
import { useOnlineStatus } from "@/hooks/use-online-status";

type Page<T> = { results: T[]; next_cursor: string | null; evaluated_at: number };
type State<P> = { key: string; pages: P[]; savedAt: number | null; cached: boolean; loading: boolean; moreLoading: boolean; error: string; stale: boolean };
export function useSmartFeed<T extends { id: string | number }, P extends Page<T>>(
  key: string,
  load: (cursor: string | null, signal: AbortSignal) => Promise<P>,
  read: () => { at: number; pages: P[] } | null,
  write: (pages: P[]) => number,
  forget: () => void,
  count: (page: P) => number,
) {
  const online = useOnlineStatus();
  const initial = useCallback((): State<P> => { const cache = read(); return { key, pages: cache?.pages ?? [], savedAt: cache?.at ?? null, cached: !!cache, loading: false, moreLoading: false, error: "", stale: false }; }, [key, read]);
  const [state, setState] = useState(initial);
  const stateRef = useRef(state), generation = useRef(0), busy = useRef(false), controller = useRef<AbortController | null>(null);
  useEffect(() => { stateRef.current = state; }, [state]);
  const run = useCallback(async (append: boolean) => {
    if (!online || (append && busy.current)) return;
    const previous = stateRef.current.key === key ? stateRef.current : initial();
    const cursor = append ? previous.pages.at(-1)?.next_cursor : null;
    if (append && (previous.cached || previous.stale || !cursor)) return;
    controller.current?.abort(); const current = ++generation.current, abort = new AbortController(); controller.current = abort; busy.current = true;
    setState({ ...previous, key, loading: !append, moreLoading: append, error: "", stale: false });
    try {
      const page = await load(cursor ?? null, abort.signal);
      if (abort.signal.aborted || generation.current !== current) return;
      if (append && previous.pages[0]) {
        const first = previous.pages[0], seen = new Set(previous.pages.flatMap(value => value.results.map(item => item.id)));
        if (page.evaluated_at !== first.evaluated_at || count(page) !== count(first) || page.results.some(item => seen.has(item.id))) throw new Error("fusion.smart.changed");
      }
      const pages = append ? [...previous.pages, page] : [page];
      setState({ key, pages, savedAt: write(pages), cached: false, loading: false, moreLoading: false, error: "", stale: false });
    } catch (error) {
      if (abort.signal.aborted || generation.current !== current) return;
      const denied = error instanceof ApiError && [401, 403, 404].includes(error.status);
      const stale = (error instanceof ApiError && error.status === 409) || (error instanceof Error && error.message === "fusion.smart.changed");
      if (denied) forget();
      const message = denied ? "fusion.smart.missing" : stale ? "fusion.smart.changed" : error instanceof ApiError ? error.serverMessage ?? "fusion.smart.failed" : "fusion.smart.failed";
      setState({ ...previous, key, pages: denied ? [] : previous.pages, savedAt: denied ? null : previous.savedAt, cached: denied ? false : previous.cached, loading: false, moreLoading: false, error: message, stale });
    } finally { if (generation.current === current) busy.current = false; }
  }, [online, key, initial, load, write, forget, count]);
  useFocusEffect(useCallback(() => {
    if (online) void run(false); else setState(initial());
    return () => { controller.current?.abort(); ++generation.current; busy.current = false; };
  }, [online, run, initial]));
  const visible = state.key === key ? state : initial();
  const page = visible.pages[0] ?? null;
  const items: T[] = visible.pages.flatMap(value => value.results);
  return { ...visible, page, items, online, total: page ? count(page) : 0,
    canMore: online && !visible.cached && !visible.stale && !!visible.pages.at(-1)?.next_cursor,
    refresh: () => { void run(false); }, more: () => { void run(true); } };
}
