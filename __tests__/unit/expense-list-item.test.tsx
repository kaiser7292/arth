import React from "react";
import { Text } from "react-native";
import { render, fireEvent } from "@testing-library/react-native";

jest.mock("nativewind", () => ({
  useColorScheme: () => ({ colorScheme: "light", setColorScheme: jest.fn() }),
}));
jest.mock("@/services/privacy-mode", () => ({ isAmountsHidden: () => false }));

import { ExpenseListItem, rowStatus } from "../../components/expense/ExpenseListItem";
import type { Expense } from "../../services/expense";

const base = {
  id: "e1",
  user_id: "u",
  amount: 1000,
  currency: "INR",
  description: "Book store",
  merchant_name: "Book store",
  category_id: null,
  payment_mode_id: null,
  account_id: null,
  date: "2026-11-16",
  status: "approved",
  nature: "realized",
  due_date: null,
  split_original_amount: null,
  money_event: null,
  purchase_group_id: null,
  is_right_spend: null,
} as unknown as Expense;

const cat = { id: "c1", name: "Books", icon: "book-outline", color: "#0F766E" } as never;

describe("rowStatus", () => {
  it("shows one status, needs review first", () => {
    expect(rowStatus({ ...base, status: "pending_review" } as Expense, "full")).toEqual({ label: "Needs review", tone: "warning" });
    expect(rowStatus(base, "full")?.label).toBe("Refunded");
    expect(rowStatus(base, "partial")?.label).toBe("Partly refunded");
    expect(rowStatus({ ...base, nature: "forecast" } as Expense, "none")?.label).toBe("Bill due");
    expect(rowStatus({ ...base, money_event: "self_transfer" } as Expense, "none")).toEqual({ label: "Transfer", tone: "transfer" });
    expect(rowStatus({ ...base, purchase_group_id: "g" } as unknown as Expense, "none")?.label).toBe("Split payment");
    expect(rowStatus(base, "none")).toBeNull();
  });

  it("tags a debit that is an EMI or money put into an investment", () => {
    expect(rowStatus({ ...base, is_loan_payment: 1 } as Expense, "none")).toEqual({ label: "EMI", tone: "accent" });
    expect(rowStatus({ ...base, is_investment: 1 } as Expense, "none")).toEqual({ label: "Investment", tone: "success" });
    expect(rowStatus({ ...base, money_event: "sip", is_investment: 1 } as Expense, "none")?.label).toBe("SIP");
  });

  it("names the money event while it waits for review", () => {
    expect(rowStatus({ ...base, status: "pending_review", money_event: "fd_open" } as Expense, "none")?.label).toBe("Review · FD deposit");
  });
});

describe("ExpenseListItem", () => {
  it("strikes through a fully refunded amount", () => {
    const { getByText } = render(<ExpenseListItem expense={base} category={cat} refundedAmount={1000} />);
    expect(getByText("Refunded")).toBeTruthy();
    const amount = getByText(/1,000/);
    expect(String(amount.props.className)).toContain("line-through");
  });

  it("shows what's left of a partial refund, with the original struck small", () => {
    const { getByText } = render(<ExpenseListItem expense={base} category={cat} refundedAmount={400} />);
    expect(getByText(/600/)).toBeTruthy();
    expect(String(getByText(/1,000/).props.className)).toContain("line-through");
    expect(getByText("Partly refunded")).toBeTruthy();
  });

  it("drops the date under a day heading but keeps a forecast's due date", () => {
    const { queryByText, rerender } = render(<ExpenseListItem expense={base} category={cat} hideDate />);
    expect(queryByText(/16 Nov/)).toBeNull();
    rerender(<ExpenseListItem expense={{ ...base, nature: "forecast", due_date: "2026-11-20" } as Expense} category={cat} hideDate />);
    expect(queryByText(/Due/)).toBeTruthy();
  });

  it("offers Add category on an untagged row and keeps the split note", () => {
    const onAdd = jest.fn();
    const { getByLabelText, getByText } = render(
      <ExpenseListItem expense={base} onAddCategory={onAdd} splitNote="Your share of ₹2,000" />,
    );
    fireEvent.press(getByLabelText("Add a category to Book store"));
    expect(onAdd).toHaveBeenCalledWith(base);
    expect(getByText("Your share of ₹2,000")).toBeTruthy();
  });

  it("shows one status beside the buttons, the caller's if given", () => {
    const pending = { ...base, status: "pending_review", nature: "forecast", due_date: "2026-11-20" } as Expense;
    const { getByText, queryByText, rerender } = render(
      <ExpenseListItem expense={pending} category={cat} actions={<Text>Buttons</Text>} statusOverride={{ label: "Forecast", tone: "warning" }} />,
    );
    expect(getByText("Forecast")).toBeTruthy();
    expect(getByText("Buttons")).toBeTruthy();
    expect(queryByText("Needs review")).toBeNull();
    rerender(<ExpenseListItem expense={pending} category={cat} actions={<Text>Buttons</Text>} />);
    expect(getByText("Needs review")).toBeTruthy();
  });

  it("keeps long-press for bulk select", () => {
    const onLongPress = jest.fn();
    const { getByText } = render(<ExpenseListItem expense={base} category={cat} onLongPress={onLongPress} />);
    fireEvent(getByText("Book store"), "longPress");
    expect(onLongPress).toHaveBeenCalled();
  });

  it("names a sub-category with its parent on the row", () => {
    const { getByText } = render(<ExpenseListItem expense={base} category={cat} categoryLabel="Shopping › Books" />);
    expect(getByText("Shopping › Books")).toBeTruthy();
  });
});
