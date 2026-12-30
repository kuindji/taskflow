import { useMemo, type ReactElement } from "react";
import { Pressable, StyleSheet, View } from "react-native";

import { useConnection } from "../connection/useConnection";
import { useSocketUp } from "../connection/useSocketUp";
import type { HomeView } from "../lib/home-view";
import type { SavedMachine } from "../lib/machines";
import type { PillStatus } from "../lib/sidebar-model";
import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { GradientEdgeHeader } from "../ui/Chrome";
import type { DropdownOption } from "../ui/dropdown-context";
import { GlassMenuButton } from "../ui/GlassMenuButton";
import { GlassIconButton } from "../ui/GlassSurface";
import { PenIcon } from "../ui/PenIcon";
import { SPACING, TAB_HEADER } from "../ui/tokens";
import { StatusDot } from "./StatusDot";

type MenuAction = "new-task" | "broadcast" | "archived-tasks" | "toggle-archived-projects";

export interface HomeHeaderProps {
    machine: SavedMachine;
    /** What the screen lists; null until this device's choice is known. */
    view: HomeView | null;
    onViewChange: (view: HomeView) => void;
    canCreateTask: boolean;
    /** False with no project or task to start a chat in. */
    canStartChat: boolean;
    showArchivedProjects: boolean;
    archivedProjectCount: number;
    onToggleArchivedProjects: () => void;
    onSettings: () => void;
    onNewChat: () => void;
    onNewTask: () => void;
    onBroadcast: () => void;
    onArchived: () => void;
}

/** The main screen's header in both views: the machine, its connection, the switch and the menu. */
export function HomeHeader(
    props: HomeHeaderProps & { onMeasuredHeight?: (height: number) => void },
): ReactElement {
    const theme = useTheme();
    const { state, transport } = useConnection();
    const socketUp = useSocketUp();
    const { view, canCreateTask, archivedProjectCount, showArchivedProjects } = props;

    const isUnreachable = state.kind === "unreachable";
    const isReconnecting = state.kind === "connecting" || (state.kind === "connected" && !socketUp);
    const online = state.kind === "connected" && !isReconnecting;
    const connectionLine = isUnreachable
        ? "Can't reach this machine"
        : isReconnecting
          ? "Reconnecting…"
          : state.kind === "connected" && state.updateSuggested
            ? "Connected, update available"
            : "Connected";
    const connectionDotStatus: PillStatus = isUnreachable
        ? "idle"
        : online
          ? "working"
          : "initializing";

    // The chat view lists no projects, so there are none to show or hide.
    const offersArchivedProjects =
        view !== "chats" && (archivedProjectCount > 0 || showArchivedProjects);
    const menuOptions = useMemo<DropdownOption<MenuAction>[]>(() => {
        const list: DropdownOption<MenuAction>[] = [
            {
                value: "new-task",
                label: "New task",
                icon: "plus",
                iconColor: theme.accent,
                disabled: !transport || !canCreateTask,
            },
            {
                value: "broadcast",
                label: "Broadcast",
                icon: "chats",
                disabled: !transport,
            },
            {
                value: "archived-tasks",
                label: "Archived tasks",
                icon: "archive",
                dividerBefore: true,
            },
        ];
        if (offersArchivedProjects) {
            list.push({
                value: "toggle-archived-projects",
                label: showArchivedProjects ? "Hide archived projects" : "Show archived projects",
                icon: "archive",
                meta: archivedProjectCount > 0 ? String(archivedProjectCount) : undefined,
            });
        }
        return list;
    }, [
        theme.accent,
        transport,
        canCreateTask,
        offersArchivedProjects,
        archivedProjectCount,
        showArchivedProjects,
    ]);

    const handleMenuSelect = (action: MenuAction) => {
        if (action === "new-task") props.onNewTask();
        else if (action === "broadcast") props.onBroadcast();
        else if (action === "archived-tasks") props.onArchived();
        else props.onToggleArchivedProjects();
    };

    return (
        <GradientEdgeHeader onMeasuredHeight={props.onMeasuredHeight}>
            <View style={TAB_HEADER.row}>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel="Open settings"
                    onPress={props.onSettings}
                    style={({ pressed }) => [styles.machineBtn, pressed && styles.pressed]}>
                    <View style={styles.titleRow}>
                        <AppText
                            weight="semibold"
                            numberOfLines={1}
                            style={[TAB_HEADER.title, { color: theme.foreground }]}>
                            {props.machine.label}
                        </AppText>
                        <PenIcon
                            name="chevron"
                            color={theme.mutedForeground}
                            size={14}
                            turn="down"
                        />
                    </View>
                    <View style={styles.lineRow}>
                        <StatusDot
                            status={connectionDotStatus}
                            interrupted={isUnreachable}
                            size={7}
                        />
                        <AppText
                            numberOfLines={1}
                            style={[TAB_HEADER.subtitle, { color: theme.mutedForeground }]}>
                            {connectionLine}
                        </AppText>
                    </View>
                </Pressable>
                <View style={styles.buttons}>
                    {view === "chats" ? (
                        <GlassIconButton
                            icon="plus"
                            accessibilityLabel="New chat"
                            disabled={!transport || !props.canStartChat}
                            onPress={props.onNewChat}
                        />
                    ) : null}
                    {view !== null ? (
                        <GlassIconButton
                            icon={view === "chats" ? "folder-tree" : "chats"}
                            accessibilityLabel={view === "chats" ? "Show projects" : "Show chats"}
                            onPress={() =>
                                props.onViewChange(view === "chats" ? "projects" : "chats")
                            }
                        />
                    ) : null}
                    <GlassMenuButton
                        accessibilityLabel="More actions"
                        options={menuOptions}
                        onSelect={handleMenuSelect}
                    />
                </View>
            </View>
        </GradientEdgeHeader>
    );
}

const styles = StyleSheet.create({
    machineBtn: { flex: 1, minWidth: 0 },
    titleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
    lineRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 3 },
    buttons: { flexDirection: "row", alignItems: "center", gap: SPACING.sm },
    pressed: { opacity: 0.6 },
});
