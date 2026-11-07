import { Text } from "react-native";
import { act, render, waitFor } from "@testing-library/react-native";
import { useAccessToken } from "./use-access-token";
import { tokenStorage } from "@/lib/tokenStorage";
import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
function Subject() { return <Text testID="token">{useAccessToken() ?? "none"}</Text>; }
beforeEach(async () => {
  useSettingsStore.setState({ serverUrl: "https://test.local" });
  useAuthStore.setState({ status: "authenticated", userId: 1 });
  await tokenStorage.setTokens("old", "refresh");
});
it("observes persisted API refreshes without a login status change", async () => {
  const ui = render(<Subject />);
  await waitFor(() => expect(ui.getByTestId("token").props.children).toBe("old"));
  await act(async () => { await tokenStorage.replaceAccessToken("refresh", "fresh"); });
  await waitFor(() => expect(ui.getByTestId("token").props.children).toBe("fresh"));
  expect(useAuthStore.getState().status).toBe("authenticated");
  await act(async () => { await tokenStorage.clearTokens(); });
  await waitFor(() => expect(ui.getByTestId("token").props.children).toBe("none"));
});
it("ignores a late secure-store read after the connection changes", async () => {
  let finish!: (token: string) => void;
  const read = jest.spyOn(tokenStorage, "getAccessToken").mockImplementationOnce(() => new Promise(r => { finish = r; }));
  const ui = render(<Subject />);
  act(() => { useSettingsStore.setState({ serverUrl: "https://other.local" }); useAuthStore.setState({ userId: 2 }); });
  await act(async () => { await tokenStorage.setTokens("other-token", "other-refresh"); finish("late-old-token"); });
  await waitFor(() => expect(ui.getByTestId("token").props.children).toBe("other-token"));
  read.mockRestore();
});
