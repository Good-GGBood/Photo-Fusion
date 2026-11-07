import { fireEvent } from "@testing-library/react-native";
import { FusionSmartAlbumsPage, FusionSmartPhotosPage } from "@librephotos/api-client";
import { SmartAlbumsScreen, SmartPhotosScreen } from "./SmartScreen";
import { mockRouter, renderWithDb, makeMockClient, jsonResponse } from "@/test/test-utils";
import { createTestDb, type TestDb } from "@/db/test-db";
import fixture from "./__fixtures__/native.json";
import i18n from "@/i18n";

const mockRefresh = jest.fn(), mockMore = jest.fn();
const mockBase = { online: true, cached: false, savedAt: 1700000000000, loading: false, moreLoading: false, error: "", total: 12, canMore: true, refresh: mockRefresh, more: mockMore };
let mockList = { ...mockBase, items: FusionSmartAlbumsPage.parse(fixture.list).results };
let mockPhotos = { ...mockBase, items: FusionSmartPhotosPage.parse(fixture.photos).results, page: FusionSmartPhotosPage.parse(fixture.photos) };
jest.mock("./useSmartAlbums", () => ({ useSmartAlbums: () => mockList, useSmartPhotos: () => mockPhotos }));
const client = makeMockClient(async () => jsonResponse({}, 404));
describe("shared native rule screens", () => {
  let database: TestDb;
  beforeEach(() => {
    database = createTestDb();
    mockList = { ...mockBase, items: FusionSmartAlbumsPage.parse(fixture.list).results };
    mockPhotos = { ...mockBase, items: FusionSmartPhotosPage.parse(fixture.photos).results, page: FusionSmartPhotosPage.parse(fixture.photos) };
    mockRefresh.mockClear(); mockMore.mockClear(); mockRouter().push.mockClear();
  });
  afterEach(() => { database.close(); });
  it("navigates from actual native album ids, offers explicit paging and keeps invalid rules visible", () => {
    const screen = renderWithDb(<SmartAlbumsScreen />, database.db, client);
    const favorite = mockList.items.find(v => v.title === "收藏的照片"); expect(favorite).toBeDefined();
    fireEvent.press(screen.getByTestId(`smart-album-${favorite?.id}`));
    expect(mockRouter().push).toHaveBeenCalledWith(`/albums/smart/${favorite?.id}`);
    expect(screen.getByText("Check rule on computer", { exact: false })).toBeTruthy();
    fireEvent.press(screen.getByTestId("smart-more")); expect(mockMore).toHaveBeenCalledTimes(1);
    fireEvent.press(screen.getByTestId("smart-refresh")); expect(mockRefresh).toHaveBeenCalledTimes(1);
  });
  it("labels cached offline results and disables refresh instead of claiming a live match", () => {
    mockList = { ...mockList, online: false, cached: true, canMore: false };
    const screen = renderWithDb(<SmartAlbumsScreen />, database.db, client);
    expect(screen.getByTestId("smart-cached")).toBeTruthy(); expect(screen.getByTestId("smart-offline")).toBeTruthy();
    fireEvent.press(screen.getByTestId("smart-refresh")); expect(mockRefresh).not.toHaveBeenCalled(); expect(screen.queryByTestId("smart-more")).toBeNull();
  });
  it("shows the original definition, opens the viewer with only this result scope and handles cold-start back", async () => {
    await i18n.changeLanguage("zh-Hans");
    const screen = renderWithDb(<SmartPhotosScreen id={fixture.photos.album.id} />, database.db, client);
    expect(screen.getByText("收藏 · 是 · 是")).toBeTruthy();
    expect(screen.getByTestId("smart-title")).toHaveTextContent("收藏的照片");
    const photo = mockPhotos.items[0];
    fireEvent.press(screen.getByTestId(`tile-${photo.id}`)); expect(mockRouter().push).toHaveBeenCalled();
    globalThis.__mockCanGoBack = false; fireEvent.press(screen.getByTestId("smart-back"));
    expect(mockRouter().replace).toHaveBeenCalledWith("/albums/smart/all"); globalThis.__mockCanGoBack = true;
  });
  it("explains a changed result and offers refresh while preventing continuation", () => {
    mockPhotos = { ...mockPhotos, error: "fusion.smart.changed", canMore: false };
    const screen = renderWithDb(<SmartPhotosScreen id={fixture.photos.album.id} />, database.db, client);
    expect(screen.getByTestId("smart-error")).toHaveTextContent("The rule or library changed. Refresh to load a consistent result."); expect(screen.queryByTestId("smart-more")).toBeNull();
  });
});
