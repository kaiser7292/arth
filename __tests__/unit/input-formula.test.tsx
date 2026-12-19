import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

jest.mock("nativewind", () => ({
  useColorScheme: () => ({ colorScheme: "light", setColorScheme: jest.fn() }),
}));

import { Input } from "../../components/ui/Input";
import { AmountInput } from "../../components/expense/AmountInput";
import { amountDigits, evaluateFormula, isFormulaMode } from "../../utils/formula";

/** A form like the app's: holds what the box hands it, and can be reset from outside. */
function Form({ initial = "", onValue }: { initial?: string; onValue?: (v: string) => void }) {
  const [value, setValue] = useState(initial);
  onValue?.(value);
  return (
    <>
      <Input formula label="Amount" value={value} onChangeText={setValue} />
      <Input label="Reset" onFocus={() => setValue("")} />
    </>
  );
}

const box = () => screen.getByLabelText("Amount");

describe("Input with formula", () => {
  it("hands the form the number while showing the expression, so Save works with the keyboard up", () => {
    let held = "";
    render(<Form onValue={(v) => (held = v)} />);
    fireEvent(box(), "focus");
    fireEvent.changeText(box(), "=5000+2500*2");
    expect(held).toBe("10000");
    expect(box().props.value).toBe("=5000+2500*2");
  });

  it("an expression that doesn't work out yet gives the form nothing, not an old answer", () => {
    let held = "";
    render(<Form onValue={(v) => (held = v)} />);
    fireEvent(box(), "focus");
    fireEvent.changeText(box(), "=5000");
    expect(held).toBe("5000");
    fireEvent.changeText(box(), "=5000+");
    expect(held).toBe("");
    expect(box().props.value).toBe("=5000+");
  });

  it("leaving the box replaces the expression with the number", () => {
    render(<Form />);
    fireEvent(box(), "focus");
    fireEvent.changeText(box(), "=100/4");
    fireEvent(box(), "blur");
    expect(box().props.value).toBe("25");
  });

  it("plain numbers pass straight through", () => {
    let held = "";
    render(<Form onValue={(v) => (held = v)} />);
    fireEvent.changeText(box(), "450");
    expect(held).toBe("450");
    expect(box().props.value).toBe("450");
  });

  it("a saved '=...' from the form is worked out on leaving", () => {
    let held = "";
    render(<Form initial="=2+2" onValue={(v) => (held = v)} />);
    fireEvent(box(), "blur");
    expect(held).toBe("4");
  });

  it("a reset from the form wins once out of the box", () => {
    let held = "x";
    render(<Form onValue={(v) => (held = v)} />);
    fireEvent(box(), "focus");
    fireEvent.changeText(box(), "=1+");
    fireEvent(box(), "blur");
    expect(box().props.value).toBe("=1+");
    fireEvent(screen.getByLabelText("Reset"), "focus");
    expect(held).toBe("");
  });
});

describe("sums without =", () => {
  it("knows a sum from a plain number", () => {
    for (const v of ["500+790", "500+", "(500+790)*2", "10000*18%", "=500", "1,000+500", "₹500+₹790", "500×2", "1000÷4"]) expect(isFormulaMode(v)).toBe(true);
    for (const v of ["500", "-500", "1,000", "8.5", "18%", "", "₹500"]) expect(isFormulaMode(v)).toBe(false);
  });

  it("works out ×, ÷ and ₹", () => {
    expect(evaluateFormula("₹500+₹790")).toBe(1290);
    expect(evaluateFormula("500×2")).toBe(1000);
    expect(evaluateFormula("1000÷4")).toBe(250);
  });

  it("an Input hands over the sum's number with no = typed", () => {
    let held = "";
    render(<Form onValue={(v) => (held = v)} />);
    fireEvent(box(), "focus");
    fireEvent.changeText(box(), "500+790");
    expect(held).toBe("1290");
    expect(box().props.value).toBe("500+790");
  });

  it("the big expense amount hands over the number while typing, so Save needs no tick first", () => {
    let held = "";
    function Big() {
      const [v, setV] = useState("");
      held = v;
      return <AmountInput value={v} onChangeText={setV} />;
    }
    render(<Big />);
    const input = screen.getByDisplayValue("");
    fireEvent(input, "focus");
    fireEvent.changeText(input, "500+790");
    expect(held).toBe("1290");
    expect(screen.getByText("= ₹1,290")).toBeTruthy();
    fireEvent.changeText(input, "500+");
    expect(held).toBe("");
    expect(screen.queryByText("Can't work this sum out")).toBeNull();
    fireEvent.changeText(input, "12.345");
    expect(held).toBe("12.34");
  });
});

describe("amountDigits: what the household goal and budget boxes keep", () => {
  it("keeps the decimals of a worked-out sum, so a division isn't saved 100 times too large", () => {
    let held = "";
    function Goal() {
      const [v, setV] = useState("");
      held = v;
      return <Input formula label="Amount" value={v} onChangeText={(t) => setV(amountDigits(t))} />;
    }
    render(<Goal />);
    fireEvent(box(), "focus");
    fireEvent.changeText(box(), "1000/3");
    expect(Number(held)).toBe(333.33);
    fireEvent(box(), "blur");
    expect(box().props.value).toBe("333.33");
  });
  it("drops everything else, and a second decimal point", () => {
    expect(["₹1,50,000", "12.5", "12.", "1.2.3", "abc", ""].map(amountDigits)).toEqual(["150000", "12.5", "12.", "1.23", "", ""]);
  });
});
