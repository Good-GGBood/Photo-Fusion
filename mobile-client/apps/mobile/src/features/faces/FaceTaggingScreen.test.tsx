import { act, cleanup, fireEvent, waitFor } from "@testing-library/react-native";
import { FaceTaggingScreen } from "./FaceTaggingScreen";
import { faceImageUrl } from "./faceImage";
import { renderWithDb, renderWithProviders, makeMockClient, jsonResponse } from "@/test/test-utils";
import { DbProvider } from "@/db/provider";
import { grantTestAccount } from "@/test/grants";
import { rememberAccountPermissions } from "@/features/albums/accountPermissions";
import { useSettingsStore } from "@/stores/settings";
import { useAuthStore } from "@/stores/auth";
import { createTestDb, type TestDb } from "@/db/test-db";
import { useToastStore } from "@/stores/toasts";
import type { ApiClient } from "@librephotos/api-client";
import { isRecord } from "@/lib/guards";
jest.mock("@/sync/triggers", () => ({ notifyOutboxWrite: jest.fn() }));
const revision = "a".repeat(64), personRevision = "b".repeat(64);
const person = { id: 3, name: "Alice", face_url: null, face_photo_url: null, face_count: 1, fusion_revision: personRevision, fusion_library: "Desktop" };

function facesResponse(results: unknown[]) {
  return { count: results.length, next: null, previous: null, results };
}

const INFERRED = facesResponse([
  { id: 10, face_url: "/media/faces/10.jpg", person: 3, person_name: "Alice", person_label_probability: null, fusion_revision: revision },
]);
const UNKNOWN = facesResponse([{ id: 20, face_url: "/media/faces/20.jpg", person: null, fusion_revision: revision }]);

function client(onLabel?: (body: unknown) => void) {
  return makeMockClient(async (url, init) => {
    if (url.endsWith("/persons/3/")) return jsonResponse(person);
    if (url.includes("/faces/?") && url.includes("inferred=true")) return jsonResponse(INFERRED);
    if (url.includes("/faces/?") && url.includes("inferred=false")) return jsonResponse(UNKNOWN);
    if (url.endsWith("/labelfaces")) {
      onLabel?.(JSON.parse(String(init?.body)));
      return jsonResponse({ status: true, results: [], updated: [], not_updated: [] });
    }
    return jsonResponse({}, 404);
  });
}

describe("faceImageUrl", () => {
  it("prepends the server origin to a relative path", () => {
    expect(faceImageUrl("https://s.local", { face_url: "/media/faces/1.jpg", image: null })).toBe(
      "https://s.local/media/faces/1.jpg"
    );
  });
  it("passes absolute URLs through and handles missing paths", () => {
    expect(faceImageUrl("https://s.local", { face_url: "https://cdn/x.jpg", image: null })).toBe("https://cdn/x.jpg");
    expect(faceImageUrl("https://s.local", { face_url: null, image: null })).toBeNull();
  });
});

describe("FaceTaggingScreen", () => {
  let t: TestDb;
  beforeEach(() => {
    t = createTestDb();
    grantTestAccount(t.db, { upload: false, edit: true, delete: false, share: false });
    useToastStore.setState({ toasts: [] });
    globalThis.__mockNetworkConnected = true;
  });
  afterEach(async () => { await act(async () => {}); cleanup(); t.close(); });
  const render = (api: ApiClient) => renderWithDb(<FaceTaggingScreen client={api} />, t.db, api);

  it.each(["upload", "delete", "share", "none"])("keeps face review readable without edit permission (%s)", async permission => {
    grantTestAccount(t.db, { upload: permission === "upload", edit: false, delete: permission === "delete", share: permission === "share" });
    const label = jest.fn();
    const screen = render(client(label));
    await waitFor(() => expect(screen.getByTestId("face-10")).toBeTruthy());
    expect(screen.getByTestId("faces-readonly")).toBeTruthy();
    expect(screen.queryByTestId("face-accept-10")).toBeNull();
    expect(screen.queryByTestId("face-reject-10")).toBeNull();
    fireEvent.press(screen.getByTestId("faces-tab-unknown"));
    await waitFor(() => expect(screen.getByTestId("face-20")).toBeDisabled());
    fireEvent.press(screen.getByTestId("face-20"));
    expect(screen.queryByTestId("faces-assign")).toBeNull();
    expect(label).not.toHaveBeenCalled();
  });

  it("rejects an old accept button immediately when the database grant was revoked", async () => {
    const label = jest.fn(), screen = render(client(label));
    await waitFor(() => expect(screen.getByTestId("face-accept-10")).toBeTruthy());
    rememberAccountPermissions(t.db, JSON.stringify(["https://test.local", 1]), { upload: true, edit: false, delete: true, share: true });
    fireEvent.press(screen.getByTestId("face-accept-10"));
    expect(label).not.toHaveBeenCalled();
  });

  it.each(["permission", "server", "user", "logout"])("does not submit a face edit when %s changes during person lookup", async change => {
    let finish: (response: Response) => void = () => { throw new Error("lookup not started"); };
    const started = jest.fn(), label = jest.fn();
    const api = makeMockClient(async (url, init) => {
      if (url.includes("/faces/?")) return jsonResponse(INFERRED);
      if (url.endsWith("/persons/3/")) { started(); return new Promise<Response>(resolve => { finish = resolve; }); }
      if (url.endsWith("/labelfaces")) { label(init?.body); return jsonResponse({ status: true, results: [], updated: [], not_updated: [] }); }
      return jsonResponse({}, 404);
    });
    const screen = render(api);
    await waitFor(() => expect(screen.getByTestId("face-accept-10")).toBeTruthy());
    fireEvent.press(screen.getByTestId("face-accept-10"));
    await waitFor(() => expect(started).toHaveBeenCalled());
    await act(async () => {
      if (change === "permission") rememberAccountPermissions(t.db, JSON.stringify(["https://test.local", 1]), { upload: false, edit: false, delete: false, share: false });
      if (change === "server") useSettingsStore.setState({ serverUrl: "https://another.local" });
      if (change === "user") useAuthStore.setState({ userId: 2 });
      if (change === "logout") useAuthStore.setState({ status: "unauthenticated", userId: null });
      finish(jsonResponse(person));
    });
    expect(label).not.toHaveBeenCalled();
  });

  it("closes selected naming state on a live revocation and starts a fresh review after regrant", async () => {
    let emit: (table?: string) => void = () => { throw new Error("not subscribed"); };
    const api = client();
    const screen = renderWithProviders(<DbProvider db={t.db} subscribe={listener => { emit = listener; return () => {}; }}><FaceTaggingScreen client={api} /></DbProvider>, api);
    fireEvent.press(screen.getByTestId("faces-tab-unknown"));
    await waitFor(() => expect(screen.getByTestId("face-20")).toBeTruthy());
    fireEvent.press(screen.getByTestId("face-20"));fireEvent.press(screen.getByTestId("faces-assign"));
    expect(screen.getByTestId("assign-name-input")).toBeTruthy();
    act(() => { rememberAccountPermissions(t.db, JSON.stringify(["https://test.local", 1]), { upload: false, edit: false, delete: false, share: false }); emit("app_meta"); });
    await waitFor(() => expect(screen.getByTestId("faces-readonly")).toBeTruthy());
    expect(screen.queryByTestId("assign-name-input")).toBeNull();
    act(() => { grantTestAccount(t.db); emit("app_meta"); });
    await waitFor(() => expect(screen.getByTestId("face-accept-10")).toBeTruthy());
    expect(screen.queryByTestId("faces-assign")).toBeNull();
    expect(screen.queryByTestId("assign-name-input")).toBeNull();
  });

  it("accepts an inferred face with its suggested name", async () => {
    let body: unknown;
    const { getByTestId } = render(client((b) => (body = b)));

    await waitFor(() => expect(getByTestId("face-accept-10")).toBeTruthy());
    fireEvent.press(getByTestId("face-accept-10"));

    expect(getByTestId("face-unconfirmed-10")).toBeTruthy();
    await waitFor(() => expect(body).toMatchObject({ face_ids: [10], person_name: "Alice", person_id: 3, fusion_preconditions: { faces: { 10: revision }, persons: { 3: personRevision } } }));
    if (!isRecord(body) || typeof body.fusion_operation_id !== "string") throw new Error("Expected a durable review identity");
    expect(body.fusion_operation_id.length).toBeGreaterThanOrEqual(20);
  });

  // The face lists are the package's useFacesQuery; labelling refreshes them through faceKeys.
  it("reloads the suggested faces after accepting one", async () => {
    let suggestedLoads = 0;
    const api = makeMockClient(async (url) => {
      if (url.endsWith("/persons/3/")) return jsonResponse(person);
      if (url.includes("/faces/?") && url.includes("inferred=true")) {
        suggestedLoads += 1;
        return jsonResponse(INFERRED);
      }
      if (url.endsWith("/labelfaces")) return jsonResponse({ status: true, results: [], updated: [], not_updated: [] });
      return jsonResponse({}, 404);
    });
    const { getByTestId } = render(api);

    await waitFor(() => expect(getByTestId("face-accept-10")).toBeTruthy());
    expect(suggestedLoads).toBe(1);
    fireEvent.press(getByTestId("face-accept-10"));

    await waitFor(() => expect(suggestedLoads).toBe(2));
  });

  it("assigns a new name to selected unknown faces", async () => {
    let body: unknown;
    const { getByTestId } = render(client((b) => (body = b)));

    fireEvent.press(getByTestId("faces-tab-unknown"));
    await waitFor(() => expect(getByTestId("face-20")).toBeTruthy());

    fireEvent.press(getByTestId("face-20"));
    await waitFor(() => expect(getByTestId("faces-assign")).toBeTruthy());
    fireEvent.press(getByTestId("faces-assign"));

    fireEvent.changeText(getByTestId("assign-name-input"), "Bob");
    fireEvent.press(getByTestId("assign-name-create"));

    await waitFor(() => expect(body).toMatchObject({ face_ids: [20], person_name: "Bob", fusion_preconditions: { faces: { 20: revision } } }));
    if (!isRecord(body) || typeof body.fusion_operation_id !== "string") throw new Error("Expected a durable review identity");
    expect(body.fusion_operation_id.length).toBeGreaterThanOrEqual(20);
  });

  it("shows an offline state when disconnected", async () => {
    globalThis.__mockNetworkConnected = false;
    const { getByTestId } = render(client());
    await waitFor(() => expect(getByTestId("faces-offline")).toBeTruthy());
  });
  it("loads the next face page instead of leaving every face after page one inaccessible", async () => {
    const pages: string[] = [];
    const api = makeMockClient(async url => {
      if (!url.includes("/faces/?")) return jsonResponse({}, 404);
      pages.push(url);
      if (url.includes("page=2")) return jsonResponse(facesResponse([{ id: 1001, face_url: null, person: 3, person_name: "Alice" }]));
      return jsonResponse({ ...INFERRED, count: 2, next: "/api/faces/?page=2" });
    });
    const screen = render(api);
    await waitFor(() => expect(screen.getByTestId("faces-more")).toBeTruthy());
    fireEvent.press(screen.getByTestId("faces-more"));
    await waitFor(() => expect(screen.getByTestId("face-accept-1001")).toBeTruthy());
    expect(pages.some(url => url.includes("page=2"))).toBe(true);
  });
});
