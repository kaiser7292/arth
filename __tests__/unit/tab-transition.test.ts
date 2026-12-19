import { Animated } from "react-native";
import { forTabSwitch, TAB_SWITCH_SPEC } from "../../constants/tab-transition";

/** The tab switch never shows two half see-through tabs (constants/tab-transition.ts). */
type Interp = { __getValue: () => number };

function at(progress: number) {
  const value = new Animated.Value(progress);
  const { sceneStyle } = forTabSwitch({ current: { progress: value } } as never);
  const style = sceneStyle as unknown as { opacity: Interp; transform: { translateX: Interp }[] };
  return { opacity: style.opacity.__getValue(), x: style.transform[0].translateX.__getValue() };
}

it("a shown tab is solid and in place", () => {
  expect(at(0)).toEqual({ opacity: 1, x: 0 });
});

it("off to either side, a tab is hidden", () => {
  expect(at(1).opacity).toBe(0);
  expect(at(-1).opacity).toBe(0);
});

it("at every moment of a switch at least one of the two tabs is solid", () => {
  // Coming in: |p| = 1 - t; going out: |p| = t (same progress curve, both directions).
  for (let t = 0; t <= 1.0001; t += 0.05) {
    const incoming = at(1 - t).opacity;
    const outgoing = at(-t).opacity;
    expect(Math.max(incoming, outgoing)).toBeCloseTo(1, 5);
  }
});

it("the tab going out stays solid and still until the new one covers it", () => {
  expect(at(0.25)).toEqual({ opacity: 1, x: 0 });
  expect(at(-0.7)).toEqual({ opacity: 1, x: 0 });
});

it("waits for the switch to reach the screen before animating", () => {
  // Started at once, the fade ran ahead of the switch, which then flashed the old tab for a frame.
  expect((TAB_SWITCH_SPEC.config as { delay?: number }).delay).toBeGreaterThan(0);
});
