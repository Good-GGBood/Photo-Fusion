import { useAuthStore } from "@/stores/auth";
import { useSettingsStore } from "@/stores/settings";
import { Text } from "react-native";
import { fireEvent } from "@testing-library/react-native";
import { makeMockClient, renderWithProviders } from "@/test/test-utils";
import { DatabaseGate } from "@/db/DatabaseGate";
import { openConnectionDb } from "@/db/open-connection";

jest.mock("@/db/open-connection", () => ({ openConnectionDb: jest.fn() }));

it("keeps the previous gallery hidden and allows retry when opening the mirror fails", async () => {
  useAuthStore.setState({ userId: 42 });
  useSettingsStore.setState({ serverUrl: "https://test.local" });
  const api = makeMockClient(async () => { throw Error("Unexpected request"); });
  const open = jest.mocked(openConnectionDb);
  open.mockRejectedValueOnce(Error("private database path")).mockImplementationOnce(() => new Promise(() => {}));
  const ui = renderWithProviders(<DatabaseGate><Text>Library</Text></DatabaseGate>, api);
  const retry = await ui.findByTestId("database-retry");
  expect(ui.queryByText("Library")).toBeNull();
  expect(ui.queryByText("private database path")).toBeNull();
  fireEvent.press(retry);
  expect(open).toHaveBeenCalledTimes(2);
  expect(ui.queryByTestId("database-retry")).toBeNull();
  expect(ui.queryByText("Library")).toBeNull();
});
