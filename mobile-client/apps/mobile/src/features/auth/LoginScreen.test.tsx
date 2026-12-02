import { LoginScreen } from "./LoginScreen";
import { fireEvent, waitFor } from "@testing-library/react-native";
import {
  makeMockClient,
  renderWithProviders,
  jsonResponse,
} from "@/test/test-utils";
import { useSettingsStore } from "@/stores/settings";
import i18n from "@/i18n";

beforeEach(() => useSettingsStore.setState({ serverUrl: null }));

describe("LoginScreen", () => {
  it("renders the server-URL-first login form", () => {
    const client = makeMockClient(
      async () => new Response("{}", { status: 200 }),
    );
    const { getByTestId } = renderWithProviders(<LoginScreen />, client);

    // Server URL field comes first (self-hosted).
    expect(getByTestId("login-title")).toBeTruthy();
    expect(getByTestId("login-server")).toBeTruthy();
    expect(getByTestId("login-username")).toBeTruthy();
    expect(getByTestId("login-password")).toBeTruthy();
    expect(getByTestId("login-submit")).toBeTruthy();
  });

  it("blocks phone loopback locally without sending any password", async () => {
    const request = jest.fn(async () => jsonResponse({}, 401));
    const ui = renderWithProviders(<LoginScreen />, makeMockClient(request));
    fireEvent.changeText(
      ui.getByTestId("login-server"),
      "http://127.0.0.1:8000",
    );
    fireEvent.changeText(ui.getByTestId("login-username"), "qa");
    fireEvent.changeText(ui.getByTestId("login-password"), "qa-password");
    fireEvent.press(ui.getByTestId("login-submit"));
    await waitFor(() =>
      expect(ui.getByTestId("login-error").props.children).toBe(
        i18n.t("fusion.loginLoopback"),
      ),
    );
    expect(request).not.toHaveBeenCalled();
  });

  it("explains an account rejection and preserves password whitespace exactly", async () => {
    const sent: unknown[] = [];
    const client = makeMockClient(async (_url, init) => {
      sent.push(JSON.parse(String(init?.body)));
      return jsonResponse({ detail: "invalid credentials" }, 401);
    });
    const ui = renderWithProviders(<LoginScreen />, client);
    fireEvent.changeText(ui.getByTestId("login-server"), "192.168.137.1:8000");
    fireEvent.changeText(ui.getByTestId("login-username"), " qa ");
    fireEvent.changeText(ui.getByTestId("login-password"), " qa password ");
    fireEvent.press(ui.getByTestId("login-submit"));
    await waitFor(() =>
      expect(ui.getByTestId("login-error").props.children).toBe(
        i18n.t("fusion.loginCredentials"),
      ),
    );
    expect(sent).toEqual([{ username: "qa", password: " qa password " }]);
    expect(useSettingsStore.getState().serverUrl).toBe(
      "http://192.168.137.1:8000",
    );
  });
});
