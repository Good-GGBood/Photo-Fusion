import { act, fireEvent, render } from "@testing-library/react-native";
import { Image } from "expo-image";
import { centerIndex, ThumbnailStrip } from "./ThumbnailStrip";

const slides = Array.from({ length: 5 }, (_, i) => ({ key: String(i) }));
const source = (slide: {key: string}) => ({ uri: "file:///sample-" + slide.key });
const event = (x: number) => ({nativeEvent: {
  contentOffset: {x, y: 0}, contentSize: {width: 504, height: 44},
  layoutMeasurement: {width: 360, height: 44}, velocity: { x: 0, y: 0 },
}});

it("snaps to the nearest centre and clamps both ends", () => {
  expect([-100, 0, 17.5, 18, 54, 105, 600].map(x => centerIndex(x, 5))).toEqual([0,0,0,1,2,3,4]);
});

it("follows the finger and momentum, commits once and ignores programmatic scroll events", () => {
  const commit = jest.fn(), preview = jest.fn();
  const ui = render(<ThumbnailStrip slides={slides} activeIndex={1} source={source}
    onSelect={commit} onPreview={preview} />);
  const list = ui.getByTestId("viewer-filmstrip-scroll");
  fireEvent.scroll(list, event(0));
  expect(preview).not.toHaveBeenCalled();
  fireEvent(list, "scrollBeginDrag", event(36));
  fireEvent.scroll(list, event(60));
  fireEvent.scroll(list, event(65));
  expect(ui.getByTestId("viewer-filmstrip-2")).toBeSelected();
  expect(preview.mock.calls).toEqual([[1], [2]]);
  fireEvent(list, "scrollEndDrag", event(84));
  fireEvent.scroll(list, event(115));
  expect(preview).toHaveBeenLastCalledWith(3);
  expect(commit).not.toHaveBeenCalled();
  fireEvent(list, "momentumScrollEnd", event(144));
  fireEvent.scroll(list, event(44));
  expect(commit.mock.calls).toEqual([[4]]);
  expect(preview).toHaveBeenLastCalledWith(null);
  fireEvent.press(ui.getByTestId("viewer-filmstrip-0"));
  expect(commit.mock.calls).toEqual([[4], [0]]);
});

it("does not commit a stationary hold and handles a slow release with no momentum", () => {
  jest.useFakeTimers();
  try {
    const commit = jest.fn(), preview = jest.fn();
    const ui = render(<ThumbnailStrip local slides={slides} activeIndex={2} source={source}
      onSelect={commit} onPreview={preview} />);
    const list = ui.getByTestId("local-filmstrip-scroll");
    fireEvent(list, "scrollBeginDrag", event(72));
    fireEvent.scroll(list, event(9));
    act(() => jest.advanceTimersByTime(300));
    expect(commit).not.toHaveBeenCalled();
    fireEvent(list, "scrollEndDrag", event(9));
    act(() => jest.advanceTimersByTime(200));
    expect(commit.mock.calls).toEqual([[0]]);
    fireEvent(list, "scrollBeginDrag", event(0));
    fireEvent(list, "scrollEndDrag", event(66));
    fireEvent.press(ui.getByTestId("local-filmstrip-3"));
    act(() => jest.advanceTimersByTime(200));
    expect(commit.mock.calls).toEqual([[0], [3]]);
  } finally {
    jest.useRealTimers();
  }
});

it("renders the selected neighbours immediately and retries a missing file with the remote thumbnail", () => {
  const many = Array.from({ length: 500 }, (_, i) => ({ key: String(i) }));
  const resolve = jest.fn((item: {key: string}, skipCache?: boolean) => ({
    uri: (skipCache ? "https://example.invalid/thumb/" : "file:///cache/") + item.key,
  }));
  const ui = render(<ThumbnailStrip slides={many} activeIndex={310} source={resolve}
    onSelect={jest.fn()} onPreview={jest.fn()} />);
  expect(ui.getByTestId("viewer-filmstrip-309")).toBeTruthy();
  expect(ui.getByTestId("viewer-filmstrip-310")).toBeSelected();
  expect(ui.getByTestId("viewer-filmstrip-311")).toBeTruthy();
  expect(ui.queryByTestId("viewer-filmstrip-0")).toBeNull();
  const image = () => {
    const node = ui.UNSAFE_getAllByType(Image).find(candidate => candidate.props.recyclingKey === "310");
    if (!node) throw new Error("Missing selected thumbnail");
    return node;
  };
  expect(image().props.source).toEqual({ uri: "file:///cache/310" });
  fireEvent(image(), "error");
  expect(image().props.source).toEqual({ uri: "https://example.invalid/thumb/310" });
  expect(image().props.onError).toBeUndefined();
});
