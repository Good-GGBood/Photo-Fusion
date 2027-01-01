import { themes } from "@/theme";
import { useSettingsStore } from "@/stores/settings";
import { useViewerSurface } from "./ViewerChrome";
import { Animated, View } from "react-native";
import { act, fireEvent, render, renderHook } from "@testing-library/react-native";
import { Image } from "expo-image";
import { centerIndex, FilmstripPreview, pageTranslation, ThumbnailStrip, useFilmstripHandoff, TapPreview, useFilmstripNavigation } from "./ThumbnailStrip";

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
  const ui = render(<ThumbnailStrip offset={new Animated.Value(0)} slides={slides} activeIndex={1} source={source}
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
    const ui = render(<ThumbnailStrip offset={new Animated.Value(0)} local slides={slides} activeIndex={2} source={source}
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
  const ui = render(<ThumbnailStrip offset={new Animated.Value(0)} slides={many} activeIndex={310} source={resolve}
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

// Use the same native interpolation configuration that drives the actual page transforms.
it("slides both neighbours through the viewport without jumping at the selection boundary", () => {
  const offset = new Animated.Value(0);
  const a = offset.interpolate(pageTranslation(1, 360, false, false));
  const b = offset.interpolate(pageTranslation(2, 360, false, false));
  const ui = render(<><Animated.View testID="a" style={{ transform: [{ translateX: a }] }} />
    <Animated.View testID="b" style={{ transform: [{ translateX: b }] }} /></>);
  for (const x of [36,45,54,63,72,63,54,45,36]) {
    act(() => offset.setValue(x));
    const left = (36 - x) * 11;
    expect(ui.getByTestId("a")).toHaveStyle({ transform: [{ translateX: left }] });
    expect(ui.getByTestId("b")).toHaveStyle({ transform: [{ translateX: left + 396 }] });
  }
  expect(pageTranslation(0, 720, true, false).outputRange).toEqual([0, 0, -760]);
  expect(pageTranslation(4, 720, false, true).outputRange).toEqual([760, 0, 0]);
});

it("keeps the same images mounted across midpoints, reversal and handoff with a bounded window", () => {
  const offset = new Animated.Value(3600);
  const many = Array.from({length: 500}, (_, i) => ({ key: String(i) }));
  const view = (activeIndex: number, previewIndex: number | null) =>
    <FilmstripPreview width={360} offset={offset} activeIndex={activeIndex} previewIndex={previewIndex}
      slides={many} source={source} local />;
  const ui = render(view(100, null));
  // Visual previews duplicate the accessible, selected filmstrip button.
  const images = () => ui.UNSAFE_getAllByType(Image);
  const frame = (i: number) => images().find(n => n.props.recyclingKey === "file:///sample-" + i);
  expect(images()).toHaveLength(7);
  const a = frame(100), b = frame(101);
  expect(a).toBeDefined();
  expect(b).toBeDefined();
  for (const i of [100,101,100,101]) {
    ui.rerender(view(100, i));
    expect(images()).toHaveLength(7);
    expect(ui.getByTestId("filmstrip-preview", { includeHiddenElements: true })).toBeTruthy();
    expect(frame(100) === a && frame(101) === b).toBe(true);
    expect(ui.getByTestId("filmstrip-preview-image", { includeHiddenElements: true }).props.source).toEqual({uri: "file:///sample-" + i});
  }
  ui.rerender(view(101, null));
  expect(frame(101) === b).toBe(true);
  expect(ui.queryByTestId("filmstrip-preview", { includeHiddenElements: true })).toBeNull();
});

it("holds the preview until both the photo and the pager are in place in either order", () => {
  const { result } = renderHook(useFilmstripHandoff);
  act(() => result.current.waitFor("b", 720));
  act(() => result.current.presented());
  act(() => result.current.onOffset(360));
  expect(result.current.pending).toBe("b");
  act(() => result.current.onOffset(719.8));
  expect(result.current.pending).toBeNull();
  act(() => result.current.waitFor("a", 0));
  act(() => result.current.onOffset(0));
  expect(result.current.pending).toBe("a");
  act(() => result.current.presented());
  expect(result.current.pending).toBeNull();
});

it("retains the landing preview beyond the old timeout and ignores late presentation of another key", () => {
  jest.useFakeTimers();
  try {
    const { result } = renderHook(useFilmstripHandoff);
    act(() => result.current.waitFor("a"));
    const old = result.current.presented;
    act(() => result.current.waitFor("b"));
    act(() => { old(); jest.advanceTimersByTime(400); });
    expect(result.current.pending).toBe("b");
    act(() => result.current.presented());
    expect(result.current.pending).toBeNull();
    act(() => result.current.waitFor("c"));
    act(() => jest.advanceTimersByTime(2100));
    expect(result.current.pending).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it("keeps the viewer out of intermediate cursor updates and cancels a tap when dragging", () => {
  let renders = 0;
  const { result } = renderHook(() => {
    renders++;
    return useFilmstripNavigation(slides, 0);
  });
  act(() => result.current.onTap(3));
  expect(result.current.tap?.key).toBe("3");
  act(() => result.current.onPreview(0));
  expect(result.current.tap).toBeNull();
  const start = renders;
  for (const i of [1,2,3,4,2,1]) {
    act(() => result.current.onPreview(i));
    expect(result.current.cursor.read()).toBe(i);
  }
  expect(renders).toBe(start);
  act(() => result.current.onPreview(null));
  expect(result.current.moving).toBe(false);
});

it("resolves only entering pages and keeps all seven previews warm at touch down", () => {
  const offset = new Animated.Value(360);
  const many = Array.from({ length: 40 }, (_, i) => ({ key: String(i) }));
  const resolve = jest.fn(source);
  const view = (index: number | null) =>
    <FilmstripPreview width={360} offset={offset} activeIndex={9} previewIndex={index}
      slides={many} source={resolve} />;
  const ui = render(view(null));
  expect(resolve).toHaveBeenCalledTimes(7);
  for (const i of [9,10,9,8,9]) ui.rerender(view(i));
  expect(resolve).toHaveBeenCalledTimes(7);
  ui.rerender(view(11));
  expect(resolve).toHaveBeenCalledTimes(10);
});

it("keeps the current page until the tapped image displays, cancelling an earlier tap", () => {
  jest.useFakeTimers();
  try {
    const commit = jest.fn(), done = jest.fn();
    const view = (index: number) => <View><TapPreview key={index} item={slides[index]} index={index}
      source={source} waiting onSelect={commit} onDone={done} /></View>;
    const ui = render(view(4));
    expect(commit).not.toHaveBeenCalled();
    fireEvent(ui.getByTestId("filmstrip-tap-image"), "display");
    ui.rerender(view(2));
    act(() => jest.advanceTimersByTime(80));
    expect(commit).not.toHaveBeenCalled();
    fireEvent(ui.getByTestId("filmstrip-tap-image"), "display");
    act(() => jest.advanceTimersByTime(80));
    expect(commit.mock.calls).toEqual([[2]]);
    expect(done).not.toHaveBeenCalled();
    ui.unmount();
  } finally { jest.useRealTimers(); }
});

it("retries an evicted computer preview and falls through to normal error handling if it stalls", () => {
  jest.useFakeTimers();
  try {
    const commit = jest.fn(), done = jest.fn();
    const resolve = (_: { key: string }, skip?: boolean) => ({ uri: skip ? "https://example.invalid/thumb" : "file:///missing" });
    const ui = render(<TapPreview item={slides[1]} index={1} source={resolve} waiting={false}
      onSelect={commit} onDone={done} />);
    fireEvent(ui.getByTestId("filmstrip-tap-image"), "error");
    expect(ui.getByTestId("filmstrip-tap-image").props.source).toEqual({ uri: "https://example.invalid/thumb" });
    expect(commit).not.toHaveBeenCalled();
    act(() => jest.advanceTimersByTime(1200));
    expect(commit.mock.calls).toEqual([[1]]);
    expect(done).toHaveBeenCalledTimes(1);
    ui.unmount();
  } finally { jest.useRealTimers(); }
});

it("follows the selected theme during taps and scrubs, reserving black for immersive mode and video", () => {
  const previous = useSettingsStore.getState().theme;
  const offset = new Animated.Value(0);
  const ui = render(<View>
    <ThumbnailStrip offset={offset} slides={slides} activeIndex={0} source={source}
      onSelect={jest.fn()} onPreview={jest.fn()} />
    <FilmstripPreview slides={slides} activeIndex={0} previewIndex={1} width={360} offset={offset} source={source} />
    <TapPreview item={slides[1]} index={1} source={source} waiting={false} onSelect={jest.fn()} onDone={jest.fn()} />
  </View>);
  const surface = renderHook(() => ({
    photo: useViewerSurface(true, false), video: useViewerSurface(true, true), hidden: useViewerSurface(false, false),
  }));
  try {
    for (const name of ["dark", "light", "wisteria", "celadon", "tide", "apricot"] as const) {
      act(() => useSettingsStore.setState({ theme: name }));
      const theme = themes[name];
      expect(surface.result.current.photo.backgroundColor).toBe(theme.background);
      expect(surface.result.current.photo.barStyle).toBe(theme.scheme === "dark" ? "light-content" : "dark-content");
      expect(surface.result.current.video.backgroundColor).toBe("#000");
      expect(surface.result.current.hidden).toMatchObject({ backgroundColor: "#000", barStyle: "light-content" });
      for (const id of ["viewer-filmstrip", "filmstrip-preview", "filmstrip-tap"]) {
        expect(ui.getByTestId(id, { includeHiddenElements: true })).toHaveStyle({ backgroundColor: theme.background });
      }
    }
  } finally {
    act(() => useSettingsStore.setState({ theme: previous }));
    ui.unmount();
    surface.unmount();
  }
});
