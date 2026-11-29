import { fireEvent } from "@testing-library/react-native";
import { CaptionSection } from "@/features/viewer/InfoSections";
import {
  jsonResponse,
  makeMockClient,
  renderWithProviders,
} from "@/test/test-utils";
import { TextPromptModal } from "./TextPromptModal";

const client = makeMockClient(async () => jsonResponse({}));

it("keeps a prompt draft while open, then resets it when the same prompt reopens", () => {
  const props = {
    title: "Rename",
    initialValue: "saved",
    submitLabel: "Save",
    onSubmit: jest.fn(),
    onCancel: jest.fn(),
  };
  const ui = renderWithProviders(
    <TextPromptModal {...props} visible />,
    client,
  );
  fireEvent.changeText(ui.getByTestId("text-prompt-input"), "draft");
  ui.rerender(<TextPromptModal {...props} title="Rename photo" visible />);
  expect(ui.getByTestId("text-prompt-input")).toHaveDisplayValue("draft");
  ui.rerender(<TextPromptModal {...props} visible={false} />);
  ui.rerender(<TextPromptModal {...props} visible />);
  expect(ui.getByTestId("text-prompt-input")).toHaveDisplayValue("saved");
  expect(props.onSubmit).not.toHaveBeenCalled();
});

it("replaces a prompt draft when its initial subject changes while visible", () => {
  const props = {
    title: "Rename",
    submitLabel: "Save",
    onSubmit: jest.fn(),
    onCancel: jest.fn(),
  };
  const ui = renderWithProviders(
    <TextPromptModal {...props} initialValue="first" visible />,
    client,
  );
  fireEvent.changeText(ui.getByTestId("text-prompt-input"), "old draft");
  ui.rerender(<TextPromptModal {...props} initialValue="second" visible />);
  expect(ui.getByTestId("text-prompt-input")).toHaveDisplayValue("second");
  fireEvent.press(ui.getByTestId("text-prompt-submit"));
  expect(props.onSubmit).toHaveBeenCalledWith("second");
});

it("preserves a caption draft on the same photo and clears it before editing the next one", () => {
  const onSave = jest.fn();
  const ui = renderWithProviders(
    <CaptionSection detail={null} photoKey="first" editable onSave={onSave} />,
    client,
  );
  fireEvent.press(ui.getByTestId("viewer-caption-edit"));
  fireEvent.changeText(
    ui.getByTestId("viewer-caption-input"),
    "first photo draft",
  );
  ui.rerender(
    <CaptionSection detail={null} photoKey="first" editable onSave={onSave} />,
  );
  expect(ui.getByTestId("viewer-caption-input")).toHaveDisplayValue(
    "first photo draft",
  );
  ui.rerender(
    <CaptionSection detail={null} photoKey="second" editable onSave={onSave} />,
  );
  expect(ui.queryByTestId("viewer-caption-input")).toBeNull();
  fireEvent.press(ui.getByTestId("viewer-caption-edit"));
  expect(ui.getByTestId("viewer-caption-input")).toHaveDisplayValue("");
  expect(onSave).not.toHaveBeenCalled();
});
