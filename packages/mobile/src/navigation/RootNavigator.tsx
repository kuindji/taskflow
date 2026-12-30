import { useIsFocused } from "@react-navigation/native";
import { createNativeStackNavigator } from "@react-navigation/native-stack";
import { closedChatOwner, useMobileStore } from "@taskflow/mobile-core";
import { type ReactElement, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AttentionScreen } from "../attention/AttentionScreen";
import { IncompatibleScreen } from "../connection/IncompatibleScreen";
import { PairScreen } from "../connection/PairScreen";
import { RevokedScreen } from "../connection/RevokedScreen";
import { useConnection } from "../connection/useConnection";
import { buildAttentionList } from "../lib/attention-list";
import { homeChrome, startsConnection, type HomeTab } from "../lib/home-tabs";
import { chatsEntry, isRegularWidth } from "../lib/layout";
import { useSessionContext, useSessionPlace } from "../lib/use-session-context";
import { workspaceOwner } from "../lib/sidebar-model";
import { LimitsScreen } from "../limits/LimitsScreen";
import { homeView } from "../native/home-view-store";
import { SessionMenuButton } from "../session/SessionMenuButton";
import { SessionScreen } from "../session/SessionScreen";
import { LicenseScreen, LicensesScreen } from "../settings/LicensesScreen";
import { SettingsScreen } from "../settings/SettingsScreen";
import { ArchivedScreen } from "../sidebar/ArchivedScreen";
import { StatusDot } from "../sidebar/StatusDot";
import { useMasterWorkspace, useSidebarSections } from "../sidebar/useSidebarSections";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { DropdownHost } from "../ui/Dropdown";
import { NavBar } from "../ui/NavBar";
import { TYPE } from "../ui/type";
import { ChatsRoute } from "./ChatsRoute";
import { HomeSplit } from "./HomeSplit";
import { HomeTabs } from "./HomeTabs";
import { leaveClosedSession, openSession } from "./open-session";
import { pendingPairLink } from "./pending-pair-link";
import { showsProjects, workspaceTarget } from "./workspace-target";
import type { RootScreenProps, RootStackParamList } from "./types";

const Stack = createNativeStackNavigator<RootStackParamList>();

function HomeRoute({ navigation }: RootScreenProps<"Home">): ReactElement {
    const { state, controller } = useConnection();
    const theme = useTheme();
    const [selected, setSelected] = useState<HomeTab>("projects");
    const openSettings = () => setSelected("settings");
    const openLicenses = () => navigation.navigate("Licenses");
    const regular = isRegularWidth(useWindowDimensions().width);
    const sections = useSidebarSections();
    const master = useMasterWorkspace();
    const waiting = useMemo(() => buildAttentionList(sections, master), [sections, master]);

    const view = useSyncExternalStore(homeView.subscribe, homeView.get);

    // A new connection starts on Projects.
    const [shownState, setShownState] = useState(state);
    if (shownState !== state) {
        setShownState(state);
        if (startsConnection(shownState, state)) setSelected("projects");
    }

    // An alert tap shows its workspace, which is in Projects.
    useEffect(
        () =>
            workspaceTarget.subscribe((target) => {
                if (showsProjects(target)) setSelected("projects");
            }),
        [],
    );

    const chrome = homeChrome(state.kind);
    if (chrome === "pair") {
        return <PairScreen onPaired={pendingPairLink.clear} onLicenses={openLicenses} />;
    }
    if (chrome === "blank" || !("machine" in state)) {
        // Reading the Keychain takes a moment; show nothing rather than the pair screen.
        return <View style={[styles.fill, { backgroundColor: theme.background }]} />;
    }

    let problem: ReactElement | null = null;
    if (state.kind === "revoked") {
        problem = (
            <RevokedScreen
                machine={state.machine}
                onPairAgain={() =>
                    navigation.navigate("Pair", { origin: state.machine.origin, manual: true })
                }
                onSwitch={openSettings}
            />
        );
    } else if (state.kind === "incompatible") {
        problem = (
            <IncompatibleScreen
                machine={state.machine}
                verdict={state.verdict}
                onRetry={() => controller.retry()}
                onSwitch={openSettings}
            />
        );
    }

    return (
        <HomeSplit
            key={state.machine.id}
            machine={state.machine}
            view={view}
            onViewChange={homeView.set}
            problem={problem}
            renderSide={(projects) => (
                <HomeTabs
                    selected={selected}
                    onSelect={setSelected}
                    view={view}
                    badges={{ attention: waiting.length }}
                    screens={{
                        projects,
                        attention: (
                            <AttentionScreen
                                rows={waiting}
                                selected={selected === "attention"}
                                onOpen={({ workspaceId, sessionId }) => {
                                    if (!regular) {
                                        openSession(navigation, sessionId);
                                        return;
                                    }
                                    workspaceTarget.post({
                                        workspaceId,
                                        sessionId,
                                        requestId: null,
                                        reveal: true,
                                        keepTab: true,
                                    });
                                }}
                            />
                        ),
                        limits: <LimitsScreen selected={selected === "limits"} />,
                        settings: (
                            <SettingsScreen
                                selected={selected === "settings"}
                                onPair={() => navigation.navigate("Pair")}
                                onSwitched={() => setSelected("projects")}
                                onLicenses={openLicenses}
                            />
                        ),
                    }}
                />
            )}
            onSettings={openSettings}
            onArchived={() => navigation.navigate("Archived")}
            onOpenSession={(sessionId) => openSession(navigation, sessionId)}
            onChats={(workspace) => {
                const owner = closedChatOwner(workspaceOwner(workspace));
                if (owner) navigation.navigate("Chats", { owner, title: workspace.title });
            }}
            projectsShown={selected === "projects"}
        />
    );
}

function SessionRoute({ navigation, route }: RootScreenProps<"Session">): ReactElement {
    const theme = useTheme();
    const { sessionId, requestId } = route.params;
    const status = useMobileStore((s) => s.sessionStatuses[sessionId] ?? "idle");
    const [headerHeight, setHeaderHeight] = useState(0);
    const [blurNonce, setBlurNonce] = useState(0);
    const context = useSessionContext(sessionId);
    const chatsOwner = context && closedChatOwner(context.owner);
    // An ended terminal stays on screen after its session has left the list, under its name.
    const [named, setNamed] = useState(context);
    if (context && context !== named) setNamed(context);
    const place = useSessionPlace(named);
    useEffect(
        () =>
            navigation.addListener("blur", () => {
                setBlurNonce((n) => n + 1);
            }),
        [navigation],
    );
    // A regular width shows sessions in the split's pane: when the window widens (Split View,
    // rotation), hand this chat to the pane, with its tab selected, and leave the stack.
    const { width } = useWindowDimensions();
    const regular = isRegularWidth(width);
    const workspaceId = context?.workspaceId ?? null;
    const isFocused = useIsFocused();
    useEffect(() => {
        // The screen on top hands over for the whole stack.
        if (!regular || !isFocused || workspaceId === null) return;
        workspaceTarget.post({
            workspaceId,
            sessionId,
            requestId: requestId ?? null,
            reveal: true,
            keepTab: true,
        });
        navigation.popToTop();
    }, [regular, isFocused, workspaceId, sessionId, requestId, navigation]);

    // The chat can go while its Chats screen is on top.
    const leave = () => leaveClosedSession(navigation, route.key, sessionId);

    const subtitle =
        named && place ? (
            <View style={styles.subtitleRow}>
                <StatusDot
                    status={status}
                    interrupted={named.ref.state === "interrupted"}
                    size={7}
                />
                <AppText
                    numberOfLines={1}
                    style={[
                        styles.subtitleProject,
                        place.task !== null && styles.subtitleProjectBeside,
                        { color: theme.mutedForeground },
                    ]}>
                    {place.name}
                </AppText>
                {place.task !== null ? (
                    <>
                        <AppText style={[styles.subtitleSlash, { color: theme.mutedForeground }]}>
                            /
                        </AppText>
                        <AppText
                            numberOfLines={1}
                            style={[styles.subtitleTask, { color: theme.mutedForeground }]}>
                            {place.task}
                        </AppText>
                    </>
                ) : null}
            </View>
        ) : undefined;

    return (
        <SafeAreaView
            edges={["left", "right"]}
            style={[styles.fill, { backgroundColor: theme.background }]}>
            <DropdownHost style={styles.fill}>
                <SessionScreen
                    sessionId={sessionId}
                    focusRequestId={requestId ?? null}
                    topInset={headerHeight}
                    topInsetReady={headerHeight > 0}
                    onGone={leave}
                />
                <NavBar
                    floating
                    onMeasuredHeight={setHeaderHeight}
                    title={named?.ref.label ?? "Session"}
                    subtitle={subtitle}
                    onBack={() => navigation.goBack()}
                    right={
                        <SessionMenuButton
                            key={sessionId}
                            sessionId={sessionId}
                            dismissKey={blurNonce}
                            onChats={
                                context && chatsOwner && chatsEntry(width) === "rows-and-menu"
                                    ? () =>
                                          navigation.navigate("Chats", {
                                              owner: chatsOwner,
                                              title: context.workspaceTitle,
                                          })
                                    : undefined
                            }
                            onClosed={leave}
                        />
                    }
                />
            </DropdownHost>
        </SafeAreaView>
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

/** Native stack: Home (the main tabs, beside the chat pane on two panes), Session, Chats, Pair, Archived, Licenses. */
export function RootNavigator(): ReactElement {
    return (
        <Stack.Navigator screenOptions={{ headerShown: false }}>
            <Stack.Screen name="Home" component={HomeRoute} />
            <Stack.Screen name="Session" component={SessionRoute} />
            <Stack.Screen name="Pair" component={PairRoute} />
            <Stack.Screen name="Chats" component={ChatsRoute} />
            <Stack.Screen name="Archived" component={ArchivedRoute} />
            <Stack.Screen name="Licenses" component={LicensesRoute} />
            <Stack.Screen name="License" component={LicenseRoute} />
        </Stack.Navigator>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    subtitleRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "center",
        gap: 5,
        maxWidth: "100%",
    },
    subtitleProject: {
        fontSize: TYPE.xs,
        lineHeight: 16,
        flexShrink: 1,
    },
    // A long project name leaves room for the task; a long task name leaves the project whole.
    subtitleProjectBeside: { flexShrink: 0, maxWidth: 110 },
    subtitleSlash: {
        fontSize: TYPE.xs,
        lineHeight: 16,
        opacity: 0.65,
    },
    subtitleTask: {
        fontSize: TYPE.xs,
        lineHeight: 16,
        flexShrink: 1,
    },
});
