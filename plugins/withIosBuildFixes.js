const {
  withAppDelegate,
  withEntitlementsPlist,
  withInfoPlist,
  withPodfile,
  withXcodeProject,
} = require("expo/config-plugins");

/**
 * Lets the iOS project build with Xcode 27 and sign with a free Apple ID.
 *
 * 1. Drops the Push Notifications entitlement that expo-notifications adds.
 *    Arth only schedules local notifications (no server), and free
 *    "Personal Team" Apple IDs can't sign an app that has it.
 * 2. Raises pods still targeting iOS < 15.1 (react-native-svg's RNSVGFilters
 *    bundle says 12.4); Xcode 27 refuses to build anything below 15.0.
 * 3. Turns off User Script Sandboxing, which stops the "Bundle React Native
 *    code and images" phase from writing main.jsbundle (EPERM).
 * 4. Moves start-up to the UIScene life cycle. Apps built with the iOS 27 SDK
 *    fail to launch without it ("UIScene life cycle is required for apps
 *    built with this SDK"), and Expo SDK 54's template still starts React
 *    Native on a plain window in AppDelegate. A SceneDelegate now makes the
 *    window and starts React Native, and passes links and opened files (an
 *    Arth backup) to AppDelegate's handlers, which scenes otherwise bypass.
 *
 * Keep this near the TOP of app.json's plugin list: Expo runs mods in reverse
 * order, so listing it before expo-notifications makes the entitlement delete
 * run after expo-notifications has added it.
 */
const MARKER = "# Arth iOS build fixes (plugins/withIosBuildFixes.js)";

const POD_FIX = `
    ${MARKER}
    installer.pods_project.targets.each do |target|
      target.build_configurations.each do |bc|
        dt = bc.build_settings['IPHONEOS_DEPLOYMENT_TARGET']
        bc.build_settings['IPHONEOS_DEPLOYMENT_TARGET'] = '15.1' if dt && dt.to_f < 15.1
      end
    end`;

const SCENE_MARKER = "// Arth: UIScene life cycle (plugins/withIosBuildFixes.js)";

/** The template's start-up on a plain window, which scenes replace. */
const WINDOW_START = /#if os\(iOS\) \|\| os\(tvOS\)\s*\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\s*\n\s*factory\.startReactNative\([\s\S]*?\)\s*\n#endif\n/;

const SCENE_DELEGATE = `
${SCENE_MARKER}
// Apps built with the iOS 27 SDK must use scenes. The scene makes the window and starts React
// Native; links and opened files arrive here and go on to AppDelegate's handlers as before.
class SceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let factory = appDelegate.reactNativeFactory else { return }
    let window = UIWindow(windowScene: windowScene)
    self.window = window
    appDelegate.window = window

    // A link or file that opened Arth reaches JavaScript as its initial URL.
    var launchOptions: [UIApplication.LaunchOptionsKey: Any] = [:]
    if let url = connectionOptions.urlContexts.first?.url {
      launchOptions[.url] = url
    }
    factory.startReactNative(withModuleName: "main", in: window, launchOptions: launchOptions)

    for context in connectionOptions.urlContexts { forward(context) }
    for activity in connectionOptions.userActivities { forward(activity) }
  }

  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts { forward(context) }
  }

  func scene(_ scene: UIScene, continue userActivity: NSUserActivity) {
    forward(userActivity)
  }

  private func forward(_ context: UIOpenURLContext) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
    if let source = context.options.sourceApplication { options[.sourceApplication] = source }
    if let annotation = context.options.annotation { options[.annotation] = annotation }
    _ = appDelegate.application(UIApplication.shared, open: context.url, options: options)
  }

  private func forward(_ activity: NSUserActivity) {
    guard let appDelegate = UIApplication.shared.delegate as? AppDelegate else { return }
    _ = appDelegate.application(UIApplication.shared, continue: activity, restorationHandler: { _ in })
  }
}
`;

/** AppDelegate starts nothing on a window of its own; the SceneDelegate above does. */
function addSceneDelegate(contents) {
  if (contents.includes(SCENE_MARKER)) return contents;
  if (!WINDOW_START.test(contents)) {
    throw new Error(
      "withIosBuildFixes: AppDelegate.swift layout changed; could not find the window + startReactNative block to move into a SceneDelegate"
    );
  }
  return (
    contents.replace(WINDOW_START, "    // The window and React Native start in SceneDelegate (UIScene life cycle).\n") +
    SCENE_DELEGATE
  );
}

function withIosBuildFixes(config) {
  config = withAppDelegate(config, (config) => {
    if (config.modResults.language !== "swift") {
      throw new Error("withIosBuildFixes: expected a Swift AppDelegate for the UIScene change");
    }
    config.modResults.contents = addSceneDelegate(config.modResults.contents);
    return config;
  });

  config = withInfoPlist(config, (config) => {
    config.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "$(PRODUCT_MODULE_NAME).SceneDelegate",
          },
        ],
      },
    };
    return config;
  });

  config = withEntitlementsPlist(config, (config) => {
    delete config.modResults["aps-environment"];
    return config;
  });

  config = withPodfile(config, (config) => {
    const podfile = config.modResults.contents;
    if (!podfile.includes(MARKER)) {
      const patched = podfile.replace(
        /(react_native_post_install\([\s\S]*?\n\s*\))/,
        `$1${POD_FIX}`
      );
      if (!patched.includes(MARKER)) {
        throw new Error(
          "withIosBuildFixes: Podfile layout changed; could not find react_native_post_install(...) to add the iOS 15.1 deployment-target fix"
        );
      }
      config.modResults.contents = patched;
    }
    return config;
  });

  return withXcodeProject(config, (config) => {
    const configs = config.modResults.pbxXCBuildConfigurationSection();
    // Set explicitly, not just when present: the template leaves it unset and
    // Xcode's "recommended settings" upgrade then turns it on.
    for (const key of Object.keys(configs)) {
      const settings = configs[key].buildSettings;
      if (settings) settings.ENABLE_USER_SCRIPT_SANDBOXING = "NO";
    }
    return config;
  });
}

module.exports = withIosBuildFixes;
module.exports.addSceneDelegate = addSceneDelegate;
