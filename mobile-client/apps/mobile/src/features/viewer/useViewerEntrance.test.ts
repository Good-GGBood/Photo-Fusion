import { act, renderHook } from "@testing-library/react-native";
import { useViewerEntrance } from "./useViewerEntrance";

it("waits for the selected photo to be centered and displayed, then stays open across swipes", () => {
  const ui = renderHook(({ key, restoring }: { key: string; restoring: boolean }) => useViewerEntrance(key, restoring), {
    initialProps: { key: "still", restoring: true },
  });
  expect(ui.result.current.waiting).toBe(true);
  expect(ui.result.current.presented).toBeUndefined();
  ui.rerender({ key: "still", restoring: false });
  expect(ui.result.current.waiting).toBe(true);
  act(() => ui.result.current.presented?.());
  expect(ui.result.current.waiting).toBe(false);
  ui.rerender({ key: "other", restoring: true });
  expect(ui.result.current.waiting).toBe(false);
  ui.rerender({ key: "still", restoring: false });
  expect(ui.result.current.waiting).toBe(false);
  ui.unmount();
});

it("shows video pages immediately and never blocks waiting for a poster", () => {
  const ui = renderHook(() => useViewerEntrance(null));
  expect(ui.result.current.waiting).toBe(false);
  expect(ui.result.current.presented).toBeUndefined();
  ui.unmount();
});

it("makes retry controls available if image delivery stalls", () => {
  jest.useFakeTimers();
  try {
    const ui = renderHook(() => useViewerEntrance("slow"));
    act(() => jest.advanceTimersByTime(1000));
    expect(ui.result.current.waiting).toBe(true);
    act(() => jest.advanceTimersByTime(300));
    expect(ui.result.current.waiting).toBe(false);
    ui.unmount();
  } finally {
    jest.useRealTimers();
  }
});
