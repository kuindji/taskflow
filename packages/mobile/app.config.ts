import type { ConfigContext, ExpoConfig } from "expo/config";

const isDevelopment = process.env.APP_VARIANT === "development";
// A separate id for development builds, so one can sit next to the TestFlight install.
const bundleIdentifier = isDevelopment
    ? "com.bearingkind.taskflow.dev"
    : "com.bearingkind.taskflow";
const appleTeamId = "9SX8S58CA8";
const deploymentTarget = "18.0";

export default ({ config }: ConfigContext): ExpoConfig => ({
    ...config,
    name: "Taskflow",
    slug: "taskflow-mobile",
    scheme: "taskflow",
    version: "0.1.0",
    icon: "./assets/icon.png",
    orientation: "default",
    userInterfaceStyle: "dark",
    ios: {
        bundleIdentifier,
        appleTeamId,
        supportsTablet: true,
        // Simulator over loopback only; release builds reach Tailscale's valid certificates. Set
        // both ways: prebuild merges into an existing Info.plist, so leaving the key out would
        // keep a development value in a later Release build.
        infoPlist: {
            // Only HTTPS and the system's own crypto: exempt from export compliance paperwork.
            ITSAppUsesNonExemptEncryption: false,
            NSAppTransportSecurity: {
                NSAllowsArbitraryLoads: false,
                NSAllowsLocalNetworking: isDevelopment,
            },
            // The viewer's Save to Photos asks for add-only access.
            NSPhotoLibraryAddUsageDescription: "Save images from chats to Photos.",
            NSPhotoLibraryUsageDescription: "Attach photos to chat messages.",
        },
    },
    plugins: [
        ["expo-build-properties", { ios: { deploymentTarget } }],
        [
            "expo-camera",
            {
                cameraPermission: "Scan the pairing code shown in Taskflow on your computer.",
                barcodeScannerEnabled: true,
            },
        ],
        "expo-secure-store",
        "expo-image",
        // Alerts only: nothing wakes the app in the background.
        ["expo-notifications", { enableBackgroundRemoteNotifications: false }],
        ["./plugins/notification-service", { deploymentTarget }],
        // Chat media plays in the foreground only; nothing records.
        ["expo-video", { supportsBackgroundPlayback: false, supportsPictureInPicture: false }],
        [
            "expo-audio",
            {
                microphonePermission: false,
                recordAudioAndroid: false,
                enableBackgroundPlayback: false,
            },
        ],
        [
            "expo-font",
            {
                fonts: [
                    "./assets/fonts/JetBrainsMono-Regular.ttf",
                    "./assets/fonts/JetBrainsMono-Bold.ttf",
                    "./assets/fonts/Rubik-Regular.ttf",
                    "./assets/fonts/Rubik-Medium.ttf",
                    "./assets/fonts/Rubik-SemiBold.ttf",
                    "./assets/fonts/Rubik-Bold.ttf",
                ],
            },
        ],
    ],
    extra: {
        // The Keychain group with the message keys, which the notification extension reads too.
        pushKeyGroup: `${appleTeamId}.${bundleIdentifier}.push`,
    },
    experiments: { reactCompiler: false },
});
