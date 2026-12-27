import React from "react";
import { fireEvent, render, within } from "@testing-library/react-native";

jest.mock("../../components/ui/Sheet", () => ({
  Sheet: ({ visible, children }: { visible: boolean; children: unknown }) => (visible ? children : null),
}));
jest.mock("react-native-safe-area-context", () => ({
  ...jest.requireActual("react-native-safe-area-context"),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("nativewind", () => ({
  useColorScheme: () => ({ colorScheme: "light", setColorScheme: jest.fn() }),
}));
const mockStorage = new Map<string, string>();
jest.mock("../../services/storage", () => ({
  settingsStorage: {
    getString: jest.fn((k: string) => mockStorage.get(k)),
    set: jest.fn((k: string, v: string) => { mockStorage.set(k, v); }),
  },
}));
jest.mock("../../utils/format", () => ({ formatAmount: (n: number) => `₹${Math.round(n)}` }));

import {
  PortfolioSearchSort,
  PortfolioSection,
  PortfolioSummary,
  usePortfolioView,
} from "../../components/portfolio/PortfolioList";
import { ListToolbar } from "../../components/ui/ListToolbar";
import type { PortfolioRow } from "../../services/portfolio-rows";

const rows: PortfolioRow[] = [
  { key: "a", title: "Mirae ELSS", details: ["443.603 units · avg ₹34"], value: 25230, pnl: { amount: 10231, pct: 68.2 } },
  { key: "b", title: "HDFC Nifty 50", details: ["132.688 units · avg ₹238"], value: 30410, pnl: { amount: -1187, pct: -3.75 } },
  { key: "c", title: "ICICI ELSS", details: ["5.189 units · avg ₹1060"], value: 5353, pnl: { amount: -147, pct: -2.7 } },
];

function Harness() {
  const { query, setQuery, sort, chooseSort, view } = usePortfolioView("test");
  return (
    <>
      <PortfolioSearchSort query={query} onQuery={setQuery} sort={sort} onSort={chooseSort} />
      <PortfolioSection title="Mutual funds" rows={view(rows)} total={rows.length} />
    </>
  );
}

function titles(getAllByText: (t: RegExp) => any[]) {
  return getAllByText(/ELSS|Nifty/).map((n) => n.props.children);
}

beforeEach(() => mockStorage.clear());

describe("PortfolioList", () => {
  it("renders rows in one section, sorted by value by default, with P&L and %", () => {
    const { getByText, getAllByText } = render(<Harness />);
    expect(getByText("Mutual funds (3)")).toBeTruthy();
    expect(titles(getAllByText)).toEqual(["HDFC Nifty 50", "Mirae ELSS", "ICICI ELSS"]);
    expect(getByText("+₹10231 (+68.20%)")).toBeTruthy();
    expect(getByText("-₹1187 (-3.75%)")).toBeTruthy();
  });

  it("filters by search and shows the matched count", () => {
    const { getByPlaceholderText, getByText, getAllByText } = render(<Harness />);
    fireEvent.changeText(getByPlaceholderText("Search name or >5000"), "elss");
    expect(getByText("Mutual funds (2 of 3)")).toBeTruthy();
    expect(titles(getAllByText)).toEqual(["Mirae ELSS", "ICICI ELSS"]);
  });

  it("sorts from the toolbar in either direction, remembering the choice", () => {
    const { getByLabelText, getByText, getAllByText } = render(<Harness />);
    fireEvent.press(getByLabelText("Sort"));
    fireEvent.press(getByText("P&L % (highest first)"));
    expect(titles(getAllByText)).toEqual(["Mirae ELSS", "ICICI ELSS", "HDFC Nifty 50"]);
    fireEvent.press(getByLabelText("Sort, on"));
    fireEvent.press(getByText("P&L % (lowest first)"));
    expect(titles(getAllByText)).toEqual(["HDFC Nifty 50", "ICICI ELSS", "Mirae ELSS"]);
    expect(JSON.parse(mockStorage.get("portfolio_sort:test")!)).toEqual({ key: "pnlPct", dir: "asc" });
  });

  it("one sort on shows its own × and no Clear all", () => {
    const { getByLabelText, getByText, queryByText } = render(<Harness />);
    fireEvent.press(getByLabelText("Sort"));
    fireEvent.press(getByText("P&L (highest first)"));
    expect(getByText("Sorted: P&L (highest first)")).toBeTruthy();
    expect(queryByText("Clear all")).toBeNull();
    fireEvent.press(getByText("Sorted: P&L (highest first)"));
    expect(queryByText("Sorted: P&L (highest first)")).toBeNull();
  });

  it("Clear all shows once two things are on", () => {
    const chips = [{ key: "a", label: "Food", onRemove: jest.fn() }, { key: "b", label: "Travel", onRemove: jest.fn() }];
    const { getByText, queryByText, rerender } = render(<ListToolbar chips={chips} />);
    expect(getByText("Clear all")).toBeTruthy();
    rerender(<ListToolbar chips={chips.slice(0, 1)} />);
    expect(queryByText("Clear all")).toBeNull();
  });

  it("shows a sync button beside sort only when the list can sync", () => {
    const onPress = jest.fn();
    const props = { query: "", onQuery: jest.fn(), sort: { key: "value" as const, dir: "desc" as const }, onSort: jest.fn() };
    const { getByLabelText, queryByLabelText, rerender } = render(<PortfolioSearchSort {...props} sync={{ label: "Open Groww to sync", onPress }} />);
    fireEvent.press(getByLabelText("Open Groww to sync"));
    expect(onPress).toHaveBeenCalledTimes(1);
    rerender(<PortfolioSearchSort {...props} />);
    expect(queryByLabelText("Open Groww to sync")).toBeNull();
  });

  it("summary shows current, invested, P&L and funds, and hides what is missing", () => {
    const { getByText, queryByText, rerender } = render(
      <PortfolioSummary current={60993} invested={52000} funds={1200} onSaveSnapshot={() => {}} saving={false} />,
    );
    expect(getByText("Current value")).toBeTruthy();
    expect(getByText("Invested")).toBeTruthy();
    expect(getByText("+₹8993 (+17.29%)")).toBeTruthy();
    expect(getByText("Available funds")).toBeTruthy();

    rerender(<PortfolioSummary current={7400} onSaveSnapshot={() => {}} saving={false} />);
    expect(queryByText("Invested")).toBeNull();
    expect(queryByText("P&L")).toBeNull();
    expect(queryByText("Available funds")).toBeNull();
  });
});
