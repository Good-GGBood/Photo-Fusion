import { fireEvent, waitFor } from "@testing-library/react-native";
import { FlashList } from "@shopify/flash-list";
import { TimelineList, TimelinePositions } from "@/components/TimelineList";
import { TimelineScreen } from "./TimelineScreen";
import { useSettingsStore } from "@/stores/settings";
import { renderWithDb } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import { remotePhoto, seedRemotePhotos } from "@/db/__tests__/fixtures";
import { useAuthStore } from "@/stores/auth";
import { runSync } from "@/sync/run";
jest.mock("@/sync/run", () => ({ runSync: jest.fn(async () => undefined) }));

const D = (y: number, m: number, d: number) => Date.UTC(y, m - 1, d);

describe("TimelineScreen (SQLite live query)", () => {
  let t: TestDb;
  beforeEach(() => {
    useSettingsStore.setState({ serverUrl: "https://test.local" });
    t = createTestDb();
  });
  afterEach(() => t.close());

  it("renders day headers + tiles from the seeded mirror", async () => {
    seedRemotePhotos(t.db, [
      remotePhoto({ id: "a", imageHash: "hashA", timestamp: D(2024, 1, 3), bucketDay: "2024-01-03" }),
      remotePhoto({ id: "b", imageHash: "hashB", timestamp: D(2024, 1, 2), bucketDay: "2024-01-02", type: "video", videoLengthMs: 15_820 }),
      remotePhoto({ id: "c", imageHash: "hashC", timestamp: D(2024, 1, 1), bucketDay: "2024-01-01", type: "motion_photo" }),
    ]);

    const { getByTestId } = renderWithDb(<TimelineScreen />, t.db);

    expect(getByTestId("timeline-title")).toBeTruthy();
    await waitFor(() => {
      expect(getByTestId("section-2024-01-03")).toBeTruthy();
      expect(getByTestId("tile-a")).toBeTruthy();
      expect(getByTestId("tile-b")).toBeTruthy();
      expect(getByTestId("video-badge-b").props.accessibilityLabel).toContain("00:15");
      expect(getByTestId("live-badge-c")).toBeTruthy();
    });
  });

  it("shows the empty state when the mirror has no photos", async () => {
    const { getByTestId } = renderWithDb(<TimelineScreen />, t.db);
    await waitFor(() => expect(getByTestId("timeline-empty")).toBeTruthy());
  });

  it("pulls a real refresh request when the timeline already contains photos", async () => {
    useAuthStore.setState({ userId: 42 });
    seedRemotePhotos(t.db, [remotePhoto({ id: "a", imageHash: "hashA" })]);
    const ui = renderWithDb(<TimelineScreen />, t.db);
    await waitFor(() => expect(ui.getByTestId("tile-a")).toBeTruthy());
    fireEvent(ui.UNSAFE_getByType(FlashList), "refresh");
    await waitFor(() => expect(runSync).toHaveBeenCalledWith(t.db, { userId: 42, reason: "refresh" }));
    useAuthStore.setState({ userId: null });
  });
});

test("only top-to-top switches share a viewport and deep returns use the new list's initial index", () => {
  const t = createTestDb();
  const memory = new TimelinePositions();
  const photos = Array.from({ length: 150 }, (_, i) => ({
    key: "device-" + i, day: "2025-01-01", imageHash: null, photoId: null, type: "image",
    localUri: "file:///demo-" + i, dominantColor: null,
  }));
  const renderAt = (scope: string) => (
    <TimelineList memory={memory} scope={scope} items={scope === "phone" ? photos.slice(0, 1) : photos}
      serverAddress="" accessToken={null} deviceOnly />
  );
  const ui = renderWithDb(renderAt("library"), t.db);
  try {
    const top = ui.getByTestId("timeline-list");
    ui.rerender(renderAt("both"));
    expect(ui.getByTestId("timeline-list")).toBe(top);
    memory.remember("both", { key: photos[130].key, day: photos[130].day, top: false });
    ui.rerender(renderAt("phone"));
    const short = ui.getByTestId("timeline-list");
    expect(short).not.toBe(top);
    ui.rerender(renderAt("both"));
    expect(ui.getByTestId("timeline-list")).not.toBe(short);
    const list = ui.UNSAFE_getByType(FlashList);
    const initial: unknown = list.props.initialScrollIndex;
    const rows: unknown = list.props.data;
    if (typeof initial !== "number" || !Array.isArray(rows)) throw new Error("missing initial anchor");
    expect(initial).toBeGreaterThan(0);
    const row: unknown = rows[initial];
    if (!row || typeof row !== "object" || !("cells" in row)) throw new Error("missing photo row");
    expect(row.cells).toContainEqual(expect.objectContaining({ item: photos[130] }));
    expect(list.props.maintainVisibleContentPosition).toEqual({ disabled: true });
  } finally {
    ui.unmount();
    t.close();
  }
});
