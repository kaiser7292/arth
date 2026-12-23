/**
 * Settings → Font: Mona Sans by default, Inter on request, and every Text follows the choice at
 * once without a restart.
 */
import { act, render } from "@testing-library/react-native";
import { Platform, StyleSheet } from "react-native";
import { Text } from "@/components/ui/Text";
import { AppFontProvider } from "@/hooks/use-app-font";
import { fontFamilyFor, getAppFont, getAppFontFamily, setAppFont } from "@/services/font-preference";
import { settingsStorage } from "@/services/storage";

const familyOf = (el: { props: { style: unknown } }) => (StyleSheet.flatten(el.props.style as never) as { fontFamily?: string } | undefined)?.fontFamily;

const realOS = Platform.OS;
// Android names: the families app.json registers. iOS is checked on its own below.
beforeEach(() => Object.defineProperty(Platform, "OS", { value: "android", configurable: true }));
afterEach(() => {
  setAppFont("mona");
  Object.defineProperty(Platform, "OS", { value: realOS, configurable: true });
});

describe("font preference", () => {
  it("is Mona Sans until someone picks Inter", () => {
    expect(getAppFont()).toBe("mona");
    expect(getAppFontFamily()).toBe("MonaSans");
    setAppFont("inter");
    expect(getAppFont()).toBe("inter");
    expect(getAppFontFamily()).toBe("Inter");
  });

  it("uses the name inside the font file on iOS, where Mona Sans has a space", () => {
    Object.defineProperty(Platform, "OS", { value: "ios", configurable: true });
    expect(fontFamilyFor("mona")).toBe("Mona Sans");
    expect(fontFamilyFor("inter")).toBe("Inter");
  });

  it("stores nothing for the default, so a backup only carries a real choice", () => {
    setAppFont("inter");
    expect(settingsStorage.getString("app_font")).toBe("inter");
    setAppFont("mona");
    expect(settingsStorage.getString("app_font")).toBeUndefined();
  });
});

describe("Text", () => {
  it("draws in the chosen font and switches when the setting changes", () => {
    const { getByText } = render(
      <AppFontProvider>
        <Text>₹1,42,500</Text>
      </AppFontProvider>,
    );
    expect(familyOf(getByText("₹1,42,500"))).toBe("MonaSans");
    act(() => setAppFont("inter"));
    expect(familyOf(getByText("₹1,42,500"))).toBe("Inter");
  });

  it("keeps a caller's own font and a font-mono class", () => {
    const { getByText } = render(
      <AppFontProvider>
        <Text style={{ fontFamily: "monospace" }}>raw sms</Text>
        <Text className="font-mono">A1B2</Text>
      </AppFontProvider>,
    );
    expect(familyOf(getByText("raw sms"))).toBe("monospace");
    expect(familyOf(getByText("A1B2"))).toBeUndefined();
  });
});
