import { useMemo, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";

import { projectCodeWell } from "../lib/project-code-well";
import { findWorkspace, type ProjectSection, type WorkspaceModel } from "../lib/sidebar-model";
import { Dropdown } from "../ui/Dropdown";
import type { DropdownOption } from "../ui/dropdown-context";
import { SPACING } from "../ui/tokens";

/** Where a chat can be started, and what to do with a choice. */
export interface WorkspaceChoices {
    sections: readonly ProjectSection[];
    master: WorkspaceModel | null;
    onChange: (workspace: WorkspaceModel) => void;
}

const branchMeta = (workspace: WorkspaceModel) =>
    workspace.branch === null ? undefined : `(${workspace.branch})`;

/** Selectors for the project and the task of a new chat. A project's own workspace is "No task". */
export function WorkspacePicker(
    props: WorkspaceChoices & { workspace: WorkspaceModel; disabled: boolean },
): ReactElement {
    const { workspace, disabled, sections, master, onChange } = props;

    const projectOptions = useMemo(() => {
        const list: DropdownOption[] = [];
        if (master) list.push({ value: master.id, label: master.title, icon: "monitor" });
        for (const { name, workspace: own } of sections) {
            list.push({
                value: own.id,
                label: name,
                codeWell: projectCodeWell(name),
                meta: branchMeta(own),
            });
        }
        return list;
    }, [sections, master]);

    const section = sections.find(({ projectId }) => projectId === workspace.projectId);
    const taskOptions = useMemo(() => {
        if (!section) return [];
        const own: DropdownOption = { value: section.workspace.id, label: "No task" };
        const tasks = section.tasks.map((task) => ({
            value: task.id,
            label: task.title,
            meta: branchMeta(task),
            disabled: !task.canStart,
        }));
        return [own, ...tasks];
    }, [section]);

    const choose = (id: string) => {
        const next = findWorkspace(sections, master, id)?.workspace;
        if (next && next.id !== workspace.id) onChange(next);
    };
    /** The chosen task's project stays; its task doesn't. */
    const projectValue = workspace.projectId === null ? workspace.id : section?.workspace.id;

    return (
        <View style={styles.fields}>
            <Dropdown
                label="Project"
                placeholder="Select a project"
                value={projectValue ?? null}
                options={projectOptions}
                disabled={disabled}
                onSelect={(id) => {
                    if (id !== projectValue) choose(id);
                }}
                style={styles.field}
            />
            {section ? (
                <Dropdown
                    label="Task"
                    placeholder="Select a task"
                    value={workspace.id}
                    options={taskOptions}
                    disabled={disabled}
                    onSelect={choose}
                    style={styles.field}
                />
            ) : null}
        </View>
    );
}

const styles = StyleSheet.create({
    fields: { gap: SPACING.md },
    field: { marginBottom: 0 },
});
