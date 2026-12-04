import React from "react";
import { act, fireEvent, render, waitFor } from "@testing-library/react-native";

jest.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null),
}));
jest.mock("../../components/ui/DateInput", () => ({
  DateInput: ({ onChange }: { onChange: (d: string) => void }) => {
    const { Text: T } = jest.requireActual("react-native");
    return (
      <>
        <T onPress={() => onChange("2026-11-01")}>pick 1 Nov</T>
        <T onPress={() => onChange("2026-11-15")}>pick 15 Nov</T>
        <T onPress={() => onChange("2026-10-01")}>pick 1 Oct</T>
      </>
    );
  },
}));
jest.mock("nativewind", () => ({
  useColorScheme: () => ({ colorScheme: "light", setColorScheme: jest.fn() }),
}));
const mockAlert = jest.fn();
jest.mock("../../hooks/use-alert", () => ({ useAlert: () => mockAlert }));
const mockSave = { holdings: jest.fn(), cash: jest.fn(), delHoldings: jest.fn(), delCash: jest.fn() };
jest.mock("../../services/financial-account", () => ({
  addOrUpdateSnapshot: (...a: unknown[]) => mockSave.holdings(...a),
  addOrUpdateFundSnapshot: (...a: unknown[]) => mockSave.cash(...a),
  deleteSnapshot: (...a: unknown[]) => mockSave.delHoldings(...a),
  deleteFundSnapshot: (...a: unknown[]) => mockSave.delCash(...a),
}));
jest.mock("../../utils/local-date", () => ({ ...jest.requireActual("../../utils/local-date"), todayIso: () => "2026-12-04" }));

import { SnapshotSheet } from "../../components/demat/SnapshotSheet";
import { buildDematMonths } from "../../services/demat-statement";

const snap = (id: string, date: string, value: number) => ({ id, date, value });
const monthsWith = (latestCash: number) =>
  buildDematMonths(
    "a",
    [snap("p3", "2026-12-03", 90000)],
    [snap("c1", "2026-11-01", 50000), snap("c2", "2026-12-02", 500), snap("c3", "2026-12-03", latestCash)],
    [],
    "2026-12-04",
  );
const [month] = monthsWith(700);
const both = month.days[0];
const cashOnly = month.days[1];

const open = (target: React.ComponentProps<typeof SnapshotSheet>["target"], latestCash = 700) => {
  const onClose = jest.fn();
  return { onClose, ...render(<SnapshotSheet accountId="a" target={target} months={monthsWith(latestCash)} onClose={onClose} />) };
};
const press = async (label: string) => {
  const buttons = mockAlert.mock.calls[0][2] as { text: string; onPress?: () => Promise<void> }[];
  await act(async () => {
    await buttons.find((b) => b.text === label)!.onPress!();
  });
};

beforeEach(() => {
  mockAlert.mockReset();
  Object.values(mockSave).forEach((m) => m.mockReset());
});

describe("SnapshotSheet", () => {
  it("adds today's snapshot, carrying the last cash forward when it's left blank", async () => {
    const { getByPlaceholderText, getByText, onClose } = open({ kind: "add" });
    fireEvent.changeText(getByPlaceholderText("e.g. 5,25,000"), "95000");
    fireEvent.press(getByText("Save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockSave.holdings).toHaveBeenCalledWith("a", "2026-12-04", 95000);
    expect(mockSave.cash).toHaveBeenCalledWith("a", "2026-12-04", 700);
  });

  it("asks for the cash instead of carrying a figure below zero, and needs a holdings value", () => {
    const { getByPlaceholderText, getByText } = open({ kind: "add" }, -200);
    fireEvent.press(getByText("Save"));
    expect(getByText("Enter what the holdings are worth")).toBeTruthy();
    fireEvent.changeText(getByPlaceholderText("e.g. 5,25,000"), "95000");
    fireEvent.press(getByText("Save"));
    expect(getByText(/went below zero/)).toBeTruthy();
    expect(mockSave.holdings).not.toHaveBeenCalled();
  });

  it.each([
    ["pick 15 Nov", "2026-11-15", 50000], // that day's cash, not today's
    ["pick 1 Nov", "2026-11-01", null], // it has its own already: kept
    ["pick 1 Oct", "2026-10-01", null], // before any cash was recorded
  ])("a blank cash box on a past day (%s) uses the cash as it was then", async (pick, date, cash) => {
    const { getByPlaceholderText, getByText, onClose } = open({ kind: "add" });
    fireEvent.press(getByText(pick));
    fireEvent.changeText(getByPlaceholderText("e.g. 5,25,000"), "95000");
    fireEvent.press(getByText("Save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockSave.holdings).toHaveBeenCalledWith("a", date, 95000);
    if (cash == null) expect(mockSave.cash).not.toHaveBeenCalled();
    else expect(mockSave.cash).toHaveBeenCalledWith("a", date, cash);
  });

  it("changes both figures saved for a day", async () => {
    const { getByDisplayValue, getByText, onClose } = open({ kind: "edit", day: both });
    fireEvent.changeText(getByDisplayValue("90000"), "91000");
    fireEvent.press(getByText("Save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockSave.holdings).toHaveBeenCalledWith("a", "2026-12-03", 91000);
    expect(mockSave.cash).toHaveBeenCalledWith("a", "2026-12-03", 700);
  });

  it("a day with only cash saved never gets a holdings value", async () => {
    const { queryByText, getByDisplayValue, getByText, onClose } = open({ kind: "edit", day: cashOnly });
    expect(queryByText("Holdings value")).toBeNull();
    fireEvent.changeText(getByDisplayValue("500"), "600");
    fireEvent.press(getByText("Save"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(mockSave.holdings).not.toHaveBeenCalled();
    expect(mockSave.cash).toHaveBeenCalledWith("a", "2026-12-02", 600);
  });

  it("deletes only the holdings value, or both, as chosen", async () => {
    const { getByText } = open({ kind: "edit", day: both });
    fireEvent.press(getByText("Delete"));
    await press("Holdings only");
    expect(mockSave.delHoldings).toHaveBeenCalledWith("p3");
    expect(mockSave.delCash).not.toHaveBeenCalled();
    await press("Delete both");
    expect(mockSave.delCash).toHaveBeenCalledWith("c3");
  });
});
