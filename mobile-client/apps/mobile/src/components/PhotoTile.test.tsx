import { render } from "@testing-library/react-native";
import { PhotoTile, type GridItem } from "./PhotoTile";
import { getThumb } from "@/sync/thumbs";

jest.mock("@/db/provider", () => ({ useDb: () => ({}) }));
jest.mock("@/sync/thumbs", () => ({ getThumb: jest.fn(() => null) }));
jest.mock("expo-image", () => ({
  Image: (props: Record<string, unknown>) => {
    const React = jest.requireActual<typeof import("react")>("react");
    const { View } = jest.requireActual<typeof import("react-native")>("react-native");
    return React.createElement(View, props);
  },
}));

const item: GridItem = { key: "test", photoId: "photo-1", imageHash: "pf_fixture_1",
  type: "image", dominantColor: null, localUri: null };
const base = "http://192.0.2.10:8000";
beforeEach(() => jest.mocked(getThumb).mockReset().mockReturnValue(null));

it("waits for an account header before starting a protected image request", () => {
  const ui = render(<PhotoTile item={item} size={100} serverAddress={base} headers={{}} />);
  expect(ui.getByTestId("thumb-test").props.source).toBeUndefined();
  ui.rerender(<PhotoTile item={item} size={100} serverAddress={base} headers={{ Authorization: "Bearer synthetic" }} />);
  expect(ui.getByTestId("thumb-test").props.source).toMatchObject({
    uri: base + "/media/square_thumbnails/pf_fixture_1", headers: { Authorization: "Bearer synthetic" },
  });
});

it("keeps local originals visible without a network token", () => {
  const ui = render(<PhotoTile item={{ ...item, localUri: "content://media/fixture" }}
    size={100} serverAddress={base} headers={{}} />);
  expect(ui.getByTestId("thumb-test").props.source).toMatchObject({ uri: "content://media/fixture" });
});

it("keeps downloaded thumbnails visible without a network token", () => {
  jest.mocked(getThumb).mockReturnValue({ photo_id: "photo-1", file_path: "file:///cache/test.jpg",
    size_bytes: 20, last_used: 1 });
  const ui = render(<PhotoTile item={item} size={100} serverAddress={base} headers={{}} />);
  expect(ui.getByTestId("thumb-test").props.source).toMatchObject({ uri: "file:///cache/test.jpg" });
});
