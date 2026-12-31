// Adds the extension that decrypts notifications (`targets/notification-service`) to the generated
// Xcode project. It also works on a project it was already added to, and after a change of variant.
import { cp, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
    type ConfigPlugin,
    withDangerousMod,
    withEntitlementsPlist,
    withXcodeProject,
} from "expo/config-plugins";

interface NativeTarget {
    name: string;
    buildConfigurationList: string;
}
/** What is used here of the `xcode` package, which ships no types. Sections also hold comments. */
interface XcodeProject {
    hash: { project: { objects: Record<string, object | undefined> } };
    pbxNativeTargetSection(): Record<string, NativeTarget | string>;
    pbxXCConfigurationList(): Record<string, { buildConfigurations: { value: string }[] }>;
    pbxXCBuildConfigurationSection(): Record<string, { buildSettings: Record<string, string> }>;
    getFirstProject(): { firstProject: { mainGroup: string } };
    addPbxGroup(files: string[], name: string, path: string): { uuid: string };
    addToPbxGroup(child: string, group: string): void;
    addTarget(name: string, type: string, folder: string): { uuid: string };
    addBuildPhase(files: string[], type: string, name: string, target: string): void;
}

/** The target, its folder in `ios` and the file inside the app. */
const NAME = "TaskflowNotifications";
const SOURCES = join("targets", "notification-service");
const ENTITLEMENTS = `${NAME}/${NAME}.entitlements`;

const quote = (value: string) => `"${value}"`;

function entitlements(group: string): string {
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>keychain-access-groups</key>
	<array>
		<string>${group}</string>
	</array>
</dict>
</plist>
`;
}

function findTarget(project: XcodeProject): NativeTarget | undefined {
    return Object.values(project.pbxNativeTargetSection()).find(
        (target): target is NativeTarget =>
            typeof target === "object" && target.name.replaceAll('"', "") === NAME,
    );
}

function addTarget(project: XcodeProject, swiftFiles: string[]): void {
    // Without these sections `addTarget` leaves out, without a word, that the app needs the target.
    const { objects } = project.hash.project;
    objects.PBXTargetDependency ??= {};
    objects.PBXContainerItemProxy ??= {};

    const group = project.addPbxGroup(swiftFiles, NAME, NAME);
    const { mainGroup } = project.getFirstProject().firstProject;
    project.addToPbxGroup(group.uuid, mainGroup);

    const { uuid } = project.addTarget(NAME, "app_extension", NAME);
    project.addBuildPhase(swiftFiles, "PBXSourcesBuildPhase", "Sources", uuid);
}

const withNotificationService: ConfigPlugin<{ deploymentTarget: string }> = (
    config,
    { deploymentTarget },
) => {
    const { bundleIdentifier, appleTeamId } = config.ios ?? {};
    const { version } = config;
    if (!bundleIdentifier || !appleTeamId || !version) {
        throw new Error(
            "The notification extension needs the bundle ID, the team and the version.",
        );
    }
    const group = `$(AppIdentifierPrefix)${bundleIdentifier}.push`;
    const buildNumber = config.ios?.buildNumber ?? "1";

    config = withEntitlementsPlist(config, (mod) => {
        // Items without a group are saved in the first one. The saved machines and their tokens are
        // such items, and the extension must not be able to read them.
        mod.modResults["keychain-access-groups"] = [
            `$(AppIdentifierPrefix)${bundleIdentifier}`,
            group,
        ];
        return mod;
    });

    config = withDangerousMod(config, [
        "ios",
        async (mod) => {
            const { projectRoot, platformProjectRoot } = mod.modRequest;
            const folder = join(platformProjectRoot, NAME);
            await rm(folder, { recursive: true, force: true });
            await cp(join(projectRoot, SOURCES), folder, { recursive: true });
            await writeFile(join(platformProjectRoot, ENTITLEMENTS), entitlements(group));
            return mod;
        },
    ]);

    return withXcodeProject(config, async (mod) => {
        const project = mod.modResults as XcodeProject;
        if (!findTarget(project)) {
            const files = await readdir(join(mod.modRequest.projectRoot, SOURCES));
            addTarget(project, files.filter((file) => file.endsWith(".swift")).sort());
        }
        const target = findTarget(project);
        if (!target) throw new Error("The notification extension wasn't added.");
        const { buildConfigurations } =
            project.pbxXCConfigurationList()[target.buildConfigurationList];
        for (const { value } of buildConfigurations) {
            project.pbxXCBuildConfigurationSection()[value].buildSettings = {
                APPLICATION_EXTENSION_API_ONLY: "YES",
                CODE_SIGN_ENTITLEMENTS: ENTITLEMENTS,
                CODE_SIGN_STYLE: "Automatic",
                // The app's own Info.plist gets the same two versions. Apple refuses an extension
                // whose versions differ.
                CURRENT_PROJECT_VERSION: quote(buildNumber),
                MARKETING_VERSION: quote(version),
                DEVELOPMENT_TEAM: appleTeamId,
                INFOPLIST_FILE: `${NAME}/Info.plist`,
                IPHONEOS_DEPLOYMENT_TARGET: deploymentTarget,
                LD_RUNPATH_SEARCH_PATHS: quote(
                    "$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks",
                ),
                PRODUCT_BUNDLE_IDENTIFIER: quote(`${bundleIdentifier}.notifications`),
                PRODUCT_NAME: NAME,
                SKIP_INSTALL: "YES",
                SWIFT_VERSION: "6.0",
                TARGETED_DEVICE_FAMILY: quote("1,2"),
            };
        }
        return mod;
    });
};

export default withNotificationService;
