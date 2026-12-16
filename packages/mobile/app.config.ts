import type { ConfigContext, ExpoConfig } from "expo/config";

const isDevelopment = process.env.APP_VARIANT === "development";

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
        bundleIdentifier: "com.kuindji.taskflow.mobile",
        appleTeamId: "9SX8S58CA8",
        supportsTablet: true,
        // Simulator over loopback only; release builds reach Tailscale's valid certificates.
        ...(isDevelopment
            ? { infoPlist: { NSAppTransportSecurity: { NSAllowsLocalNetworking: true } } }
            : {}),
    },
    plugins: [
        ["expo-build-properties", { ios: { deploymentTarget: "18.0" } }],
        [
            "expo-camera",
            {
                cameraPermission: "Scan the pairing code shown in Taskflow on your computer.",
                barcodeScannerEnabled: true,
            },
        ],
        "expo-secure-store",
        [
            "expo-font",
            {
                fonts: [
                    "./assets/fonts/JetBrainsMono-Regular.ttf",
                    "./assets/fonts/JetBrainsMono-Bold.ttf",
                ],
            },
        ],
    ],
    experiments: { reactCompiler: false },
});
