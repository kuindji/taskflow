import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useEffect, useSyncExternalStore, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { IncompatibleScreen } from "../connection/IncompatibleScreen";
import { MachinesScreen } from "../connection/MachinesScreen";
import { PairScreen } from "../connection/PairScreen";
import { RevokedScreen } from "../connection/RevokedScreen";
import { useConnection } from "../connection/useConnection";
import { ArchivedScreen } from "../sidebar/ArchivedScreen";
import { useTheme } from "../theme/useTheme";
import { NavBar } from "../ui/NavBar";
import { SessionPlaceholder } from "../workspace/SessionPlaceholder";
import { HomeSplit } from "./HomeSplit";
import { pendingPairLink } from "./pending-pair-link";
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
            return <PairScreen onPaired={pendingPairLink.clear} />;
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
                    onOpenSession={(workspace, pill) =>
                        navigation.navigate("Session", {
                            workspaceId: workspace.id,
                            sessionId: pill.sessionId,
                            label: pill.label,
                            type: pill.type,
                            mode: pill.mode,
                            workspaceTitle: workspace.title,
                        })
                    }
                />
            );
    }
}

function SessionRoute({ navigation, route }: RootScreenProps<"Session">): ReactElement {
    const theme = useTheme();
    const { state } = useConnection();
    const machineLabel = "machine" in state ? state.machine.label : "this machine";
    const { label, type, mode, workspaceTitle } = route.params;

    return (
        <SafeAreaView style={[styles.fill, { backgroundColor: theme.background }]}>
            <NavBar title={label} onBack={() => navigation.goBack()} />
            <SessionPlaceholder
                label={label}
                type={type}
                mode={mode}
                workspaceTitle={workspaceTitle}
                machineLabel={machineLabel}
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
        />
    );
}

function PairRoute({ navigation, route }: RootScreenProps<"Pair">): ReactElement {
    const params = route.params;
    // Any way out of this route (Back, swipe-back, pairing) dismisses the link; a navigator
    // reset unmounts it without this event, so the link survives a revocation reset.
    useEffect(() => navigation.addListener("beforeRemove", pendingPairLink.clear), [navigation]);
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

function ArchivedRoute({ navigation }: RootScreenProps<"Archived">): ReactElement {
    return <ArchivedScreen onBack={() => navigation.goBack()} />;
}

/** Native stack: Home (Sidebar or two-pane HomeSplit), Session, Machines, Pair, Archived. */
export function RootNavigator(): ReactElement {
    return (
        <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Home" component={HomeRoute} />
            <Stack.Screen name="Session" component={SessionRoute} />
            <Stack.Screen name="Machines" component={MachinesRoute} />
            <Stack.Screen name="Pair" component={PairRoute} />
            <Stack.Screen name="Archived" component={ArchivedRoute} />
        </Stack.Navigator>
    );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
