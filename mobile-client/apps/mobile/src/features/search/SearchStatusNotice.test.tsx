import { act, render } from "@testing-library/react-native";
import { I18nextProvider } from "react-i18next";
import i18n, { changeAppLanguage } from "@/i18n";
import { SearchStatusNotice } from "./SearchStatusNotice";
import type { SearchPhotosResult } from "@librephotos/api-client";

type Status = NonNullable<SearchPhotosResult["fusionSearch"]>;
const statuses: Status[] = [
  { mode: "semantic", reason: null },
  { mode: "metadata", reason: "unsupported_language" },
  { mode: "metadata", reason: "no_index" },
  { mode: "metadata", reason: "native_unavailable" },
];

afterEach(async () => { await act(() => changeAppLanguage("en")); });

it.each(["en", "zh-Hans"])("renders all actual engine states in %s with no raw keys or engine internals", async language => {
  await act(() => changeAppLanguage(language));
  for (const status of statuses) {
    const key = status.mode === "semantic" ? "semantic" : status.reason;
    const view = render(<I18nextProvider i18n={i18n}><SearchStatusNotice status={status} /></I18nextProvider>);
    const notice = view.getByTestId(`search-status-${key}`);
    expect(view.getByText(i18n.t(`fusion.searchStatus.${key}.title`))).toBeTruthy();
    expect(view.getByText(i18n.t(`fusion.searchStatus.${key}.detail`))).toBeTruthy();
    expect(notice).not.toHaveTextContent(/fusion\.searchStatus|active_model|native_unavailable/);
    expect(notice.props.accessibilityLiveRegion).toBe("polite");
    view.unmount();
  }
});

it("does not infer AI status for older servers", () => {
  const view = render(<SearchStatusNotice status={undefined} />);
  expect(view.toJSON()).toBeNull();
});
