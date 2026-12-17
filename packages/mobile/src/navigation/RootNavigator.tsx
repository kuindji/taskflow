import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { useEffect, useSyncExternalStore, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { IncompatibleScreen } from "../connection/IncompatibleScreen";
import { MachinesScreen } from "../connection/MachinesScreen";
import { PairScreen } from "../connection/PairScreen";
import { RevokedScreen } from "../connection/RevokedScreen";
import { useConnection } from "../connection/useConnection";
import { HomeScreen } from "../screens/HomeScreen";
import { useTheme } from "../theme/useTheme";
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
            return <HomeScreen machine={state.machine} onMachines={openMachines} />;
    }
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

/** One stack: Home (whatever the connection state shows), Machines and Pair. */
export function RootNavigator(): ReactElement {
    return (
        <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Home" component={HomeRoute} />
            <Stack.Screen name="Machines" component={MachinesRoute} />
            <Stack.Screen name="Pair" component={PairRoute} />
        </Stack.Navigator>
    );
}

const styles = StyleSheet.create({ fill: { flex: 1 } });
