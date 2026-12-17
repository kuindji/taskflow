import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useMobileStore } from "@taskflow/mobile-core";
import { useEffect, useMemo, useSyncExternalStore, type ReactElement } from "react";
import { StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { IncompatibleScreen } from "../connection/IncompatibleScreen";
import { MachinesScreen } from "../connection/MachinesScreen";
import { PairScreen } from "../connection/PairScreen";
import { RevokedScreen } from "../connection/RevokedScreen";
import { useConnection } from "../connection/useConnection";
import { isRegularWidth } from "../lib/layout";
import { findSessionContext } from "../lib/session-lookup";
import { SessionScreen } from "../session/SessionScreen";
import { LicenseScreen, LicensesScreen } from "../settings/LicensesScreen";
import { ArchivedScreen } from "../sidebar/ArchivedScreen";
import { useTheme } from "../theme/useTheme";
import { NavBar } from "../ui/NavBar";
import { TYPE } from "../ui/type";
import { HomeSplit } from "./HomeSplit";
import { openSession } from "./open-session";
import { pendingPairLink } from "./pending-pair-link";
import { workspaceTarget } from "./workspace-target";
import type { RootScreenProps, RootStackParamList } from "./types";

const Stack = createNativeStackNavigator<RootStackParamList>();

function HomeRoute({ navigation }: RootScreenProps<"Home">): ReactElement {
    const { state, controller } = useConnection();
    const theme = useTheme();
    const openMachines = () => navigation.navigate("Machines");

    switch (state.kind) {
        case "starting":
            // Reading the Keychain takes a moment; show nothing rather than the pair screen.
            return <View style={[styles.fill, { backgroundColor: theme.background }]} />;
        case "no-machines":
            return (
                <PairScreen
                    onPaired={pendingPairLink.clear}
                    onLicenses={() => navigation.navigate("Licenses")}
                />
            );
        case "revoked":
            return (
                <RevokedScreen
                    machine={state.machine}
                    onPairAgain={() =>
                        navigation.navigate("Pair", { origin: state.machine.origin, manual: true })
                    }
                    onSwitch={openMachines}
                />
            );
        case "incompatible":
            return (
                <IncompatibleScreen
                    machine={state.machine}
                    verdict={state.verdict}
                    onRetry={() => controller.retry()}
                    onSwitch={openMachines}
                />
            );
        default:
            return (
                <HomeSplit
                    machine={state.machine}
                    onMachines={openMachines}
                    onArchived={() => navigation.navigate("Archived")}
                    onOpenSession={(sessionId) => openSession(navigation, sessionId)}
                />
            );
    }
}

function SessionRoute({ navigation, route }: RootScreenProps<"Session">): ReactElement {
    const theme = useTheme();
    const { sessionId, requestId } = route.params;
    const projects = useMobileStore((s) => s.projects);
    const tasks = useMobileStore((s) => s.tasks);
    const context = useMemo(
        () => findSessionContext(projects, tasks, sessionId),
        [projects, tasks, sessionId],
    );
    // A regular width shows sessions in the split's pane: when the window widens (Split View,
    // rotation), hand this chat to the pane, with its tab selected, and leave the stack.
    const regular = isRegularWidth(useWindowDimensions().width);
    const workspaceId = context?.workspaceId ?? null;
    useEffect(() => {
        if (!regular || workspaceId === null) return;
        workspaceTarget.post({
            workspaceId,
            sessionId,
            requestId: requestId ?? null,
            reveal: true,
        });
        navigation.popToTop();
    }, [regular, workspaceId, sessionId, requestId, navigation]);

    return (
        <SafeAreaView
            edges={["top", "left", "right"]}
            style={[styles.fill, { backgroundColor: theme.background }]}>
            <NavBar title={context?.ref.label ?? "Session"} onBack={() => navigation.goBack()} />
            {context ? (
                <Text numberOfLines={1} style={[styles.subtitle, { color: theme.mutedForeground }]}>
                    {context.ref.type} · {context.workspaceTitle}
                </Text>
            ) : null}
            <SessionScreen
                sessionId={sessionId}
                focusRequestId={requestId ?? null}
                onGone={() => navigation.goBack()}
            />
        </SafeAreaView>
    );
}

function MachinesRoute({ navigation }: RootScreenProps<"Machines">): ReactElement {
    return (
        <MachinesScreen
            onBack={() => navigation.goBack()}
            onPair={() => navigation.navigate("Pair")}
            onSwitched={() => navigation.popToTop()}
            onLicenses={() => navigation.navigate("Licenses")}
        />
    );
}

function PairRoute({ navigation, route }: RootScreenProps<"Pair">): ReactElement {
    const params = route.params;
    const { controller } = useConnection();
    // Any way out of this route (Back, swipe-back, pairing) dismisses the link and stops a
    // pairing in flight from switching machines; a navigator reset unmounts it without this
    // event, so the link survives a revocation reset.
    useEffect(
        () =>
            navigation.addListener("beforeRemove", () => {
                pendingPairLink.clear();
                controller.cancelPair();
            }),
        [navigation, controller],
    );
    // A reset mid-pairing reopened this link; once that pairing succeeds, close it.
    const pairedVersion = useSyncExternalStore(pendingPairLink.subscribe, pendingPairLink.version);
    useEffect(() => {
        if (pendingPairLink.wasPaired(params)) navigation.popToTop();
    }, [pairedVersion, params, navigation]);
    // A new link while this route shows updates its params; the key gives it a fresh form.
    return (
        <PairScreen
            key={`${params?.origin ?? ""}|${params?.code ?? ""}|${params?.manual ? "m" : ""}`}
            initial={params}
            onBack={() => navigation.goBack()}
            onPaired={() => navigation.popToTop()}
        />
    );
}

function LicensesRoute({ navigation }: RootScreenProps<"Licenses">): ReactElement {
    return (
        <LicensesScreen
            onBack={() => navigation.goBack()}
            onOpen={(entryKey) => navigation.navigate("License", { entryKey })}
        />
    );
}

function LicenseRoute({ navigation, route }: RootScreenProps<"License">): ReactElement {
    return <LicenseScreen entryKey={route.params.entryKey} onBack={() => navigation.goBack()} />;
}

function ArchivedRoute({ navigation }: RootScreenProps<"Archived">): ReactElement {
    return <ArchivedScreen onBack={() => navigation.goBack()} />;
}

/** Native stack: Home (Sidebar or two-pane HomeSplit), Session, Machines, Pair, Archived, Licenses. */
export function RootNavigator(): ReactElement {
    return (
        <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Home" component={HomeRoute} />
            <Stack.Screen name="Session" component={SessionRoute} />
            <Stack.Screen name="Machines" component={MachinesRoute} />
            <Stack.Screen name="Pair" component={PairRoute} />
            <Stack.Screen name="Archived" component={ArchivedRoute} />
            <Stack.Screen name="Licenses" component={LicensesRoute} />
            <Stack.Screen name="License" component={LicenseRoute} />
        </Stack.Navigator>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    subtitle: {
        fontSize: TYPE.caption,
        textAlign: "center",
        paddingBottom: 6,
        paddingHorizontal: 16,
    },
});
