import { useEffect } from "react";
import { Text } from "react-native";
import { act, cleanup, render, waitFor } from "@testing-library/react-native";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { photoGridKeys } from "@librephotos/api-client";
import { AppProviders } from "./AppProviders";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";

function Probe({ read, observe }: { read: (scope: string, client: QueryClient) => Promise<string>; observe: (client: QueryClient) => void }) {
  const owner = useAuthStore(s => s.userId), server = useSettingsStore(s => s.serverUrl);
  const client = useQueryClient();
  useEffect(() => observe(client), [client, observe]);
  const result = useQuery({
    queryKey: photoGridKeys.search("same", "all", "semantic"),
    queryFn: context => read(`${server}/${owner}`, context.client),
  });
  return <Text testID="scope-result">{result.data ?? "loading"}</Text>;
}

const observedQueries = new Set<{ destroy(): void }>();

afterEach(() => {
  cleanup();
  // A removed provider's observers can schedule GC after its cache was cleared.
  // Release those detached queries too, so this test owns no five-minute timers.
  for (const query of observedQueries) query.destroy();
  observedQueries.clear();
  useAuthStore.setState({ status: "unknown", userId: null });
  useSettingsStore.setState({ serverUrl: null });
});

it.each(["server", "owner"])("rebinds actual query observers on a %s switch and ignores late previous responses", async change => {
  useSettingsStore.setState({ serverUrl: "https://first.test" });
  useAuthStore.setState({ status: "authenticated", userId: 1 });
  const clients: QueryClient[] = [], requests: { scope: string; client: QueryClient }[] = [];
  let resolveOld: (value: string) => void = () => { throw new Error("Old request not started"); };
  let resolveNew: (value: string) => void = () => { throw new Error("New request not started"); };
  const read = (scope: string, client: QueryClient) => {
    requests.push({ scope, client });
    return new Promise<string>(resolve => { if (requests.length === 1) resolveOld = resolve; else resolveNew = resolve; });
  };
  const observe = (client: QueryClient) => {
    clients.push(client);
    for (const query of client.getQueryCache().getAll()) observedQueries.add(query);
  };
  const ui = render(<AppProviders><Probe read={read} observe={observe} /></AppProviders>);
  await waitFor(() => expect(requests).toHaveLength(1));
  await act(async () => {
    if (change === "server") useSettingsStore.setState({ serverUrl: "https://second.test" });
    else useAuthStore.setState({ userId: 2 });
  });
  await waitFor(() => expect(clients).toHaveLength(2));
  await waitFor(() => expect(requests).toHaveLength(2));
  expect(requests[1]?.client).toBe(clients[1]);
  expect(requests[1]?.client).not.toBe(clients[0]);
  await act(async () => { resolveNew("new-scope"); });
  await waitFor(() => expect(ui.getByTestId("scope-result")).toHaveTextContent("new-scope"));
  await act(async () => { resolveOld("old-scope"); });
  expect(ui.getByTestId("scope-result")).toHaveTextContent("new-scope");
  expect(clients[0]?.getQueryCache().getAll()).toHaveLength(0);
});
