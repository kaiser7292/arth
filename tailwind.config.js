const fs = require("fs");
const path = require("path");

/**
 * Resolve the token file by walking up from this config's own directory.
 *
 * A plain `require("./constants/design-tokens.js")` breaks the Android build: NativeWind/Metro
 * resolves tailwind.config.js relative to `android/` during Expo autolinking, so the build copies
 * this file to `android/tailwind.config.js` (see .github/workflows/build-apk.yml). From there a
 * relative require points at `android/constants/...`, which does not exist. Walking up finds the
 * real file from either location.
 */
function loadTokens() {
  let dir = __dirname;
  for (let i = 0; i < 4; i++) {
    const candidate = path.join(dir, "constants", "design-tokens.js");
    if (fs.existsSync(candidate)) return require(candidate);
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error("tailwind.config.js: cannot locate constants/design-tokens.js from " + __dirname);
}

const { SEMANTIC, TYPE, SCALE_OVERRIDES, RADIUS } = loadTokens();

/**
 * Maps a semantic role to a Tailwind colour backed by its CSS variable.
 *
 * The `<alpha-value>` placeholder is what makes `bg-primary/10` work: Tailwind converts any theme
 * colour string containing it into a function, then `withAlphaVariable` substitutes the modifier.
 * This only parses because the variable holds RGB channels rather than hex — see design-tokens.js.
 */
const role = (name) => `rgb(var(--color-${name}) / <alpha-value>)`;

/** @type {import('tailwindcss').Config} */
module.exports = {
  // preview/ is the design-system harness. It is scanned so gallery-only classes compile,
  // and it costs the app bundle nothing: Metro never resolves preview/ for a native build.
  content: [
    "./app/**/*.{js,jsx,ts,tsx}",
    "./components/**/*.{js,jsx,ts,tsx}",
    "./preview/**/*.{js,jsx,ts,tsx}",
    // Component class recipes (COMPONENTS.button.base etc.) live in the design tokens. Without
    // this, any class used ONLY there was never generated - which is why buttons rendered with
    // square corners despite asking for rounded-control.
    "./constants/**/*.{js,ts}",
  ],
  presets: [require("nativewind/preset")],
  darkMode: "class",
  theme: {
    extend: {
      borderRadius: {
        control: RADIUS.control,
        card: RADIUS.card,
        sheet: RADIUS.sheet,
        pill: RADIUS.pill,
      },

      // SCALE_OVERRIDES last: it deliberately redefines Tailwind's own xs/sm steps.
      fontSize: { ...TYPE, ...SCALE_OVERRIDES },

      fontFamily: {
        // Mona Sans is the default; Text sets the family chosen in Settings → Font inline.
        sans: ["MonaSans", "system-ui", "sans-serif"],
        mono: ["monospace"],
      },

      colors: {
        /* ---- new semantic roles: one token, both themes, no `dark:` variant needed ---- */
        background: role("background"),
        card: role("card"),
        foreground: role("foreground"),
        "muted-foreground": role("muted-foreground"),
        "faint-foreground": role("faint-foreground"),
        primary: {
          DEFAULT: role("primary"),
          foreground: role("primary-foreground"),
        },
        accent: {
          DEFAULT: role("accent"),
          solid: role("accent-solid"),
        },

        border: role("border"),
        success: role("success"),
        danger: role("danger"),
        warning: role("warning"),
      },
    },
  },
  plugins: [],
};
