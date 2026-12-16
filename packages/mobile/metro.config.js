const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, "../..");

/** @type {import("expo/metro-config").MetroConfig} */
const config = getDefaultConfig(projectRoot);

// One copy of each of these, whoever imports it: `useSdkSessionStore` is created inside
// @taskflow/session-ui, and a second React or zustand breaks its hooks.
const SINGLETONS = ["react", "react-native", "zustand"];
const singletonOrigin = path.join(projectRoot, "index.ts");

function isSingleton(moduleName) {
    return SINGLETONS.some((name) => moduleName === name || moduleName.startsWith(`${name}/`));
}

config.watchFolders = [...new Set([...(config.watchFolders ?? []), workspaceRoot])];
config.resolver.unstable_enablePackageExports = true;
config.resolver.resolveRequest = (context, moduleName, platform) => {
    if (isSingleton(moduleName)) {
        // Resolve as if this package imported it, so every importer gets the same file.
        return context.resolveRequest(
            { ...context, originModulePath: singletonOrigin },
            moduleName,
            platform,
        );
    }
    return context.resolveRequest(context, moduleName, platform);
};

module.exports = config;
