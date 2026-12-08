/**
 * withIosBuildFixes moves iOS start-up to the UIScene life cycle (apps built with the iOS 27 SDK
 * fail to launch without it). Runs the AppDelegate change on the AppDelegate Expo's own template
 * ships, so an Expo upgrade that changes it fails here rather than at launch on an iPhone.
 */

import { readFileSync } from "fs";
import { gunzipSync } from "zlib";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { addSceneDelegate } = require("../../plugins/withIosBuildFixes");

/** AppDelegate.swift from Expo's template archive, read in place (a tar is 512-byte blocks). */
function templateAppDelegate(): string {
  const tar = gunzipSync(readFileSync(require.resolve("expo/template.tgz")));
  for (let at = 0; at + 512 <= tar.length; ) {
    const name = tar.toString("utf8", at, at + 100).replace(/\u0000.*$/s, "");
    if (!name) break;
    const size = parseInt(tar.toString("utf8", at + 124, at + 136).replace(/\u0000.*$/s, "").trim() || "0", 8);
    if (name.endsWith("ios/HelloWorld/AppDelegate.swift")) return tar.toString("utf8", at + 512, at + 512 + size);
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error("AppDelegate.swift not found in expo/template.tgz");
}

describe("UIScene start-up", () => {
  const original = templateAppDelegate();
  const patched = addSceneDelegate(original);

  it("stops AppDelegate starting React Native on a window of its own", () => {
    const appDelegate = patched.slice(0, patched.indexOf("class SceneDelegate"));
    expect(appDelegate).not.toContain("UIWindow(frame: UIScreen.main.bounds)");
    expect(appDelegate).not.toContain("startReactNative");
    expect(appDelegate).toContain("bindReactNativeFactory(factory)");
  });

  it("starts React Native from a SceneDelegate, and passes links and files on", () => {
    expect(patched).toContain("class SceneDelegate: UIResponder, UIWindowSceneDelegate");
    expect(patched).toContain("UIWindow(windowScene: windowScene)");
    expect(patched).toContain('factory.startReactNative(withModuleName: "main", in: window, launchOptions: launchOptions)');
    expect(patched).toContain("openURLContexts");
    expect(patched).toContain("appDelegate.application(UIApplication.shared, open: context.url, options: options)");
  });

  it("changes nothing the second time", () => {
    expect(addSceneDelegate(patched)).toBe(patched);
  });

  it("fails loudly if the template's start-up changes", () => {
    expect(() => addSceneDelegate("public class AppDelegate: ExpoAppDelegate {}")).toThrow(/layout changed/);
  });
});
