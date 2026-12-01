import { Easing } from "react-native";
import type { BottomTabNavigationOptions } from "@react-navigation/bottom-tabs";

type SceneStyleInterpolator = NonNullable<BottomTabNavigationOptions["sceneStyleInterpolator"]>;
type TransitionSpec = NonNullable<BottomTabNavigationOptions["transitionSpec"]>;

/**
 * Switching bottom tabs (app/(tabs)/_layout.tsx).
 *
 * React Navigation's "shift" cross-fades: the old tab fades out while the new one fades in, so
 * halfway through both are half see-through and the previous tab shows as a ghost over the new
 * one, worst when the phone is busy. Here the new tab (drawn on top) fades and slides in over the
 * old one, which stays solid underneath; the old one only fades once it's fully covered.
 *
 * `progress` runs 1 or -1 (off to a side) to 0 (shown). The tab coming in goes |p| 1 -> 0, the one
 * going out 0 -> 1, and both see the same curve: solid while |p| <= 0.7, fading over the outer 30%.
 * So the incoming tab is solid 30% of the way in, and the outgoing one stays solid until well after.
 * Less of the old tab shows through than with the library's cross-fade, though not none.
 */
export const forTabSwitch: SceneStyleInterpolator = ({ current }) => {
  return {
    sceneStyle: {
      opacity: current.progress.interpolate({
        inputRange: [-1, -0.7, 0, 0.7, 1],
        outputRange: [0, 1, 1, 1, 0],
        extrapolate: "clamp",
      }),
      transform: [
        {
          translateX: current.progress.interpolate({
            inputRange: [-1, -0.7, 0, 0.7, 1],
            outputRange: [-16, 0, 0, 0, 16],
            extrapolate: "clamp",
          }),
        },
      ],
    },
  };
};

/** The fade-in is the first ~30% (~70 ms with the ease): reads as motion, never as a wait. */
export const TAB_SWITCH_SPEC: TransitionSpec = {
  animation: "timing",
  config: { duration: 200, easing: Easing.inOut(Easing.ease) },
};
