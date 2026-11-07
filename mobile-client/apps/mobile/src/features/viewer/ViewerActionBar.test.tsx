import { fireEvent } from "@testing-library/react-native";
import { TEST_PERMISSIONS } from "@/test/grants";
import { ViewerActionBar } from "./ViewerActionBar";
import {
  renderWithProviders,
  makeMockClient,
  jsonResponse,
} from "@/test/test-utils";

function setup(
  overrides: Partial<React.ComponentProps<typeof ViewerActionBar>> = {},
) {
  const handlers = {
    onToggleFavorite: jest.fn<void, []>(),
    onToggleHide: jest.fn<void, []>(),
    onToggleTrash: jest.fn<void, []>(),
    onShare: jest.fn<void, []>(),
    onRate: jest.fn<void, [rating: number]>(),
  };
  const client = makeMockClient(async () => jsonResponse({}, 404));
  const utils = renderWithProviders(
    <ViewerActionBar
      isFavorite={false}
      hidden={false}
      inTrashcan={false}
      isPublic={false}
      rating={0}
      isOnline
      bottomInset={0}
      {...handlers}
      {...overrides}
      permissions={overrides.permissions ?? TEST_PERMISSIONS}
    />,
    client,
  );
  return { ...utils, handlers };
}

describe("ViewerActionBar", () => {
  it("dispatches favorite/hide/trash", () => {
    const { getByTestId, handlers } = setup();
    fireEvent.press(getByTestId("viewer-favorite"));
    fireEvent.press(getByTestId("viewer-hide"));
    fireEvent.press(getByTestId("viewer-trash"));
    expect(handlers.onToggleFavorite).toHaveBeenCalled();
    expect(handlers.onToggleHide).toHaveBeenCalled();
    expect(handlers.onToggleTrash).toHaveBeenCalled();
  });

  it("keeps Photo Fusion ratings hidden even when the server has a rating", () => {
    const { queryByTestId, handlers } = setup({ rating: 4 });
    expect(queryByTestId("viewer-rating")).toBeNull();
    expect(queryByTestId("viewer-star-4")).toBeNull();
    expect(handlers.onRate).not.toHaveBeenCalled();
  });

  it("shows Restore instead of Trash when the photo is trashed", () => {
    const { getByText } = setup({ inTrashcan: true });
    expect(getByText("Restore")).toBeTruthy();
  });

  /**
   * Native sharing has no offline creation representation, so it cannot ride the outbox. It
   * must SAY it needs a connection rather than sit there looking tappable and
   * doing nothing (doc 07 §4).
   */
  it("disables native sharing offline and explains why", () => {
    const { getByTestId, getByText, handlers } = setup({ isOnline: false });
    fireEvent.press(getByTestId("viewer-share"));
    expect(handlers.onShare).not.toHaveBeenCalled();
    expect(getByText("Needs a connection")).toBeTruthy();
  });

  it("keeps the offline-capable actions working offline", () => {
    const { getByTestId, handlers } = setup({ isOnline: false });
    fireEvent.press(getByTestId("viewer-favorite"));
    expect(handlers.onToggleFavorite).toHaveBeenCalled();
  });
});

it("shows only sharing for a share-only account and keeps read-only viewers free of mutation controls", () => {
  const permissions = {
    upload: false,
    edit: false,
    delete: false,
    share: true,
  };
  const view = setup({ permissions });
  expect(view.getByTestId("viewer-share")).toBeTruthy();
  expect(view.queryByTestId("viewer-favorite")).toBeNull();
  expect(view.queryByTestId("viewer-trash")).toBeNull();
  const readonly = setup({ permissions: { ...permissions, share: false } });
  expect(readonly.queryByTestId("viewer-action-bar")).toBeNull();
});
it("allows delete-only restoration without editing or sharing controls", () => {
  const view = setup({
    inTrashcan: true,
    permissions: { upload: false, edit: false, delete: true, share: false },
  });
  expect(view.getByText("Restore")).toBeTruthy();
  expect(view.queryByTestId("viewer-favorite")).toBeNull();
  expect(view.queryByTestId("viewer-share")).toBeNull();
});
