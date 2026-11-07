import { fireEvent } from "@testing-library/react-native";
import { TEST_PERMISSIONS } from "@/test/grants";
import { SelectionActionBar } from "./SelectionActionBar";
import {
  renderWithProviders,
  makeMockClient,
  jsonResponse,
} from "@/test/test-utils";

function setup(
  overrides: Partial<React.ComponentProps<typeof SelectionActionBar>> = {},
) {
  const handlers = {
    onFavorite: jest.fn<void, []>(),
    onHide: jest.fn<void, []>(),
    onTrash: jest.fn<void, []>(),
    onAddToAlbum: jest.fn<void, []>(),
    onCancel: jest.fn<void, []>(),
  };
  const client = makeMockClient(async () => jsonResponse({}, 404));
  const utils = renderWithProviders(
    <SelectionActionBar
      count={2}
      isOnline={true}
      {...handlers}
      {...overrides}
      permissions={overrides.permissions ?? TEST_PERMISSIONS}
    />,
    client,
  );
  return { ...utils, handlers };
}

describe("SelectionActionBar", () => {
  it("shows the selected count and dispatches offline actions", () => {
    const { getByTestId, handlers } = setup();
    expect(getByTestId("selection-count")).toBeTruthy();
    fireEvent.press(getByTestId("action-favorite"));
    fireEvent.press(getByTestId("action-hide"));
    fireEvent.press(getByTestId("action-trash"));
    fireEvent.press(getByTestId("action-add-album"));
    expect(handlers.onFavorite).toHaveBeenCalled();
    expect(handlers.onHide).toHaveBeenCalled();
    expect(handlers.onTrash).toHaveBeenCalled();
    expect(handlers.onAddToAlbum).toHaveBeenCalled();
  });

  it("disables online-only actions when offline", () => {
    const onDownload = jest.fn<void, []>();
    const { getByTestId } = setup({ isOnline: false, onDownload });
    fireEvent.press(getByTestId("action-download"));
    // Offline: the online-only handler must NOT fire.
    expect(onDownload).not.toHaveBeenCalled();
    expect(
      getByTestId("action-download").props.accessibilityState,
    ).toHaveProperty("disabled", true);
  });

  it("enables online-only actions when online", () => {
    const onDownload = jest.fn<void, []>();
    const { getByTestId } = setup({ isOnline: true, onDownload });
    fireEvent.press(getByTestId("action-download"));
    expect(onDownload).toHaveBeenCalled();
  });

  it("renders a remove-from-album action only when provided", () => {
    const onRemoveFromAlbum = jest.fn<void, []>();
    const { getByTestId, queryByTestId, handlers } = setup();
    expect(queryByTestId("action-remove-album")).toBeNull();
    const withRemove = setup({ onRemoveFromAlbum });
    void handlers;
    fireEvent.press(withRemove.getByTestId("action-remove-album"));
    expect(onRemoveFromAlbum).toHaveBeenCalled();
    void getByTestId;
  });
});

it("separates edit, delete and share grants and hides actions without a handler", () => {
  const permissions = {
    upload: false,
    edit: false,
    delete: false,
    share: true,
  };
  const onShareLink = jest.fn<void, []>();
  const sharing = setup({ permissions, onShareLink });
  fireEvent.press(sharing.getByTestId("action-share-link"));
  expect(onShareLink).toHaveBeenCalledTimes(1);
  expect(sharing.queryByTestId("action-favorite")).toBeNull();
  expect(sharing.queryByTestId("action-trash")).toBeNull();
  const editing = setup({
    permissions: { ...permissions, edit: true, share: false },
  });
  expect(editing.getByTestId("action-add-album")).toBeTruthy();
  expect(editing.queryByTestId("action-trash")).toBeNull();
  expect(editing.queryByTestId("action-download")).toBeNull();
  expect(editing.queryByTestId("action-delete-permanent")).toBeNull();
  const reading = setup({
    permissions: { ...permissions, share: false },
    readOnlyMessage: "Read only",
  });
  expect(reading.getByTestId("selection-read-only")).toBeTruthy();
  expect(reading.getByTestId("selection-cancel")).toBeTruthy();
  expect(reading.queryByTestId("action-add-album")).toBeNull();
});
