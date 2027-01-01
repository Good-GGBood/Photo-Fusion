import { act, fireEvent } from "@testing-library/react-native";
import { useVideoPlayer } from "expo-video";
import { AppState, Platform } from "react-native";
import { makeMockClient, renderWithProviders } from "@/test/test-utils";
import { VideoSlide } from "./VideoSlide";

test("Android transport owns pause, wake, replay and accessible seeking without paging or toggling chrome", () => {
  const os = Platform.OS;
  const previous = AppState.currentState;
  AppState.currentState = "active";
  Object.defineProperty(Platform, "OS", { configurable: true, value: "android" });
  jest.useFakeTimers();
  try {
    const toggle = jest.fn();
    const ui = renderWithProviders(<VideoSlide active chrome onTap={toggle} testID="film"
      uri="content://media/video/1" headers={{}} posterUri={null} width={390} height={680} />,
      makeMockClient(async () => { throw new Error("No network in the player controls"); }));
    expect(ui.getByTestId("film").props.nativeControls).toBe(false);
    const result = jest.mocked(useVideoPlayer).mock.results.at(-1);
    if (result?.type !== "return") throw new Error("No video player");
    const player = result.value as ReturnType<typeof useVideoPlayer> & {
      emit(name: string, event?: object): void;
    };
    Object.assign(player, { playing: true, duration: 15 });
    act(() => {
      player.emit("playingChange", { isPlaying: true });
      player.emit("sourceLoad", { duration: 15 });
      player.emit("timeUpdate", { currentTime: 3 });
    });
    expect(ui.getByTestId("video-clock")).toHaveTextContent("0:03");
    act(() => jest.advanceTimersByTime(4000));
    expect(ui.queryByTestId("video-toggle")).toBeNull();
    fireEvent.press(ui.getByTestId("video-surface"));
    fireEvent.press(ui.getByTestId("video-toggle"));
    expect(player.pause).toHaveBeenCalledTimes(1);
    Object.assign(player, { playing: false });
    act(() => player.emit("playingChange", { isPlaying: false }));
    fireEvent(ui.getByTestId("video-seek"), "accessibilityAction", { nativeEvent: { actionName: "increment" } });
    expect(player.currentTime).toBe(8);
    act(() => jest.advanceTimersByTime(4000));
    expect(ui.getByTestId("video-clock")).toHaveTextContent("0:08");
    const bar = ui.getByTestId("video-seek");
    fireEvent(bar, "layout", { nativeEvent: { layout: { width: 200 } } });
    fireEvent(bar, "responderGrant", { nativeEvent: { locationX: 12 } });
    fireEvent(bar, "responderMove", { nativeEvent: { locationX: 140 } });
    expect(ui.getByTestId("video-clock")).toHaveTextContent("0:10");
    expect(player.currentTime).toBe(8);
    fireEvent(bar, "responderRelease", { nativeEvent: { locationX: 160 } });
    expect(player.currentTime).toBe(12);
    expect(player.play).toHaveBeenCalledTimes(1);
    // A late sample or an end notification from before the seek must not
    // snap the clock back. Releasing again uses the last screen coordinate.
    act(() => {
      player.emit("timeUpdate", { currentTime: 3 });
      player.emit("playToEnd");
    });
    expect(ui.getByTestId("video-clock")).toHaveTextContent("0:12");
    fireEvent(bar, "responderGrant", { nativeEvent: { pageX: 240, locationX: 160 } });
    act(() => jest.advanceTimersByTime(135));
    fireEvent(bar, "responderMove", { nativeEvent: { pageX: 140, locationX: 190 } });
    expect(player.currentTime).toBeCloseTo(4.5);
    expect(player.scrubbingModeOptions.scrubbingModeEnabled).toBe(true);
    fireEvent(bar, "responderRelease", { nativeEvent: { pageX: 114, locationX: 190 } });
    expect(player.currentTime).toBeCloseTo(2.55);
    expect(player.scrubbingModeOptions.scrubbingModeEnabled).toBe(false);
    act(() => player.emit("timeUpdate", { currentTime: 12 }));
    expect(ui.getByTestId("video-clock")).toHaveTextContent("0:02");
    fireEvent(bar, "responderGrant", { nativeEvent: { locationX: 40 } });
    act(() => jest.advanceTimersByTime(125));
    fireEvent(bar, "responderMove", { nativeEvent: { locationX: 120 } });
    expect(player.currentTime).toBe(9);
    fireEvent(bar, "responderTerminate");
    expect(player.currentTime).toBeCloseTo(2.55);
    expect(player.scrubbingModeOptions.scrubbingModeEnabled).toBe(false);
    Object.assign(player, { playing: true });
    act(() => {
      jest.advanceTimersByTime(1100);
      player.emit("timeUpdate", { currentTime: 3.65 });
    });
    expect(ui.getByTestId("video-clock")).toHaveTextContent("0:03");
    Object.assign(player, { playing: false });
    act(() => jest.advanceTimersByTime(2100));
    act(() => player.emit("playToEnd"));
    fireEvent.press(ui.getByTestId("video-toggle"));
    expect(player.currentTime).toBe(0);
    expect(player.play).toHaveBeenCalledTimes(2);
    expect(toggle).not.toHaveBeenCalled();
    fireEvent.press(ui.getByTestId("video-surface"));
    expect(toggle).toHaveBeenCalledTimes(1);
    ui.unmount();
  } finally {
    jest.useRealTimers();
    AppState.currentState = previous;
    Object.defineProperty(Platform, "OS", { configurable: true, value: os });
  }
});
