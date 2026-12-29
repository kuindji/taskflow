import { branchPlaceAndAge, freeBranches, type GitBranch } from "@taskflow/shared";
import { useMemo, useState, type ReactElement } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";

import { useTheme } from "../theme/useTheme";
import { AppText } from "../ui/AppText";
import { Field } from "../ui/Field";
import { PenIcon } from "../ui/PenIcon";
import { RADIUS, SPACING } from "../ui/tokens";
import { TYPE } from "../ui/type";
import type { ProjectBranches } from "./useProjectBranches";

export const NEW_BRANCH_LABEL = "New branch";
const EMPTY_BRANCHES: GitBranch[] = [];

/** What a worktree task starts on: a new branch (null), or an existing one that is free. */
export function BranchPicker({
    branches,
    value,
    onPick,
}: {
    branches: ProjectBranches;
    value: string | null;
    onPick: (branch: string | null) => void;
}): ReactElement {
    const theme = useTheme();
    const [search, setSearch] = useState("");

    const all = branches.result?.branches ?? EMPTY_BRANCHES;
    const rows = useMemo<(GitBranch | null)[]>(() => {
        const free = freeBranches(all, search);
        return search.trim() ? free : [null, ...free];
    }, [all, search]);

    let note = branches.error;
    if (branches.refreshing) note = "Checking origin…";
    else if (!branches.result) note ??= "Loading branches…";
    else if (branches.result?.originReached === false) note = "Could not reach origin";
    const hasBranches = rows.some((row) => row !== null);
    const isEmpty = !hasBranches && !branches.refreshing && branches.result !== null;
    const notes = [isEmpty ? "No free branches found" : null, note];

    return (
        <View style={styles.fill}>
            <Field
                label="Search branches"
                hideLabel
                placeholder="Search..."
                value={search}
                onChangeText={setSearch}
                autoCapitalize="none"
                clearButtonMode="while-editing"
                returnKeyType="search"
                containerStyle={styles.search}
            />
            <FlatList
                data={rows}
                keyExtractor={(row) => row?.name ?? ""}
                automaticallyAdjustKeyboardInsets
                keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag"
                contentContainerStyle={styles.list}
                renderItem={({ item }) => {
                    const name = item?.name ?? null;
                    const selected = name === value;
                    return (
                        <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ selected }}
                            onPress={() => onPick(name)}
                            style={({ pressed }) => [
                                styles.row,
                                (selected || pressed) && { backgroundColor: theme.selectedOnCard },
                            ]}>
                            <View style={styles.copy}>
                                <AppText
                                    weight={selected ? "semibold" : "regular"}
                                    numberOfLines={1}
                                    ellipsizeMode="middle"
                                    style={[styles.name, { color: theme.foreground }]}>
                                    {name ?? NEW_BRANCH_LABEL}
                                </AppText>
                                {item ? (
                                    <AppText
                                        style={[styles.meta, { color: theme.mutedForeground }]}>
                                        {branchPlaceAndAge(item)}
                                    </AppText>
                                ) : null}
                            </View>
                            {selected ? (
                                <PenIcon name="check" color={theme.accent} size={14} />
                            ) : null}
                        </Pressable>
                    );
                }}
                ListFooterComponent={
                    <>
                        {notes.map((text) =>
                            text === null ? null : (
                                <AppText
                                    key={text}
                                    style={[styles.note, { color: theme.mutedForeground }]}>
                                    {text}
                                </AppText>
                            ),
                        )}
                    </>
                }
            />
        </View>
    );
}

const styles = StyleSheet.create({
    fill: { flex: 1 },
    search: { marginHorizontal: SPACING.md, marginTop: SPACING.sm, marginBottom: SPACING.sm },
    list: { paddingHorizontal: SPACING.md, paddingBottom: 28 },
    row: {
        flexDirection: "row",
        alignItems: "center",
        gap: 12,
        minHeight: 52,
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: RADIUS.md,
    },
    copy: { flex: 1, minWidth: 0 },
    name: { fontSize: TYPE.second, lineHeight: 20 },
    meta: { fontSize: TYPE.xs, lineHeight: 16, marginTop: 2 },
    note: {
        fontSize: TYPE.caption,
        lineHeight: 19,
        paddingHorizontal: 14,
        paddingTop: 10,
    },
});
