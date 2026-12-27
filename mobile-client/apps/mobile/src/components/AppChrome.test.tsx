import { fireEvent } from "@testing-library/react-native";
import { usePathname } from "expo-router";
import { createTestDb } from "@/db/test-db";
import { renderWithDb } from "@/test/test-utils";
import { AppChrome } from "./AppChrome";

jest.mock("expo-router", () => ({ usePathname: jest.fn() }));
jest.mock("@/hooks/use-online-status", () => ({ useOnlineStatus: () => false }));

it("keeps the local map header clear of the computer sync warning", () => {
  jest.mocked(usePathname).mockReturnValue("/local");
  const onBannerHeight = jest.fn();
  const ui = renderWithDb(<AppChrome onBannerHeight={onBannerHeight} />, createTestDb().db);
  expect(ui.queryByTestId("offline-banner")).toBeNull();
  expect(onBannerHeight).toHaveBeenCalledWith(0);
});

it("reserves the measured height of a wrapping offline warning on computer screens", () => {
  jest.mocked(usePathname).mockReturnValue("/");
  const onBannerHeight = jest.fn();
  const ui = renderWithDb(<AppChrome onBannerHeight={onBannerHeight} />, createTestDb().db);
  fireEvent(ui.getByTestId("offline-banner"), "layout", { nativeEvent: { layout: { height: 56 } } });
  expect(onBannerHeight).toHaveBeenCalledWith(56);
});
