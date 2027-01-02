import { readFile, readdir, unlink, mkdir } from "fs/promises";
import type { Dirent } from "fs";
import { basename, dirname, join, resolve } from "path";
import type {
    ActionDefinition,
    BuiltinActionId,
    BuiltinActionOverride,
    FlowDefinition,
    FlowRun,
} from "@taskflow/shared";
import { getFlowRunOwnerId } from "@taskflow/shared";
import { acquireFileMutationLock } from "./file-mutation-lock";
import { parseSavedSessionMode, withStoredMode } from "./saved-mode-storage";
import { writeJsonAtomic } from "./write-file-atomic";

const FLOW_RUN_SEPARATOR = "--";

function isSafeFlowIdSegment(value: string): boolean {
    return (
        value.length > 0 &&
        value !== "." &&
        value !== ".." &&
        !value.includes("/") &&
        !value.includes("\\") &&
        !value.includes("\0") &&
        !value.includes("..")
    );
}

function assertSafeFlowIdSegment(value: string, label: string): void {
    if (!isSafeFlowIdSegment(value)) {
        throw new Error(`Invalid ${label}: "${value}"`);
    }
}

/** The action fields a partial update may change. */
export type ActionDefinitionPatch = Partial<
    Pick<ActionDefinition, "name" | "prompt" | "sessionType" | "sessionMode" | "standalone">
>;

/** The flow fields a partial update may change. */
export type FlowDefinitionPatch = Partial<Pick<FlowDefinition, "name" | "description">>;

function isMissingFileError(error: unknown): error is NodeJS.ErrnoException {
    return error instanceof Error && "code" in error && error.code === "ENOENT";
}

function hasId(entry: unknown, id: string): boolean {
    return typeof entry === "object" && entry !== null && "id" in entry && entry.id === id;
}

function assertValidFlowDefinition(flow: FlowDefinition): void {
    if (typeof flow.id !== "string" || !isSafeFlowIdSegment(flow.id)) {
        throw new Error(`Flow has an invalid id: "${flow.id}"`);
    }

    if (flow.actions.length === 0) {
        throw new Error(`Flow "${flow.id}" must define at least one action`);
    }

    if (flow.loop !== undefined && typeof flow.loop !== "boolean") {
        throw new Error(`Flow "${flow.id}" has a non-boolean loop value`);
    }

    for (const entry of flow.actions) {
        const hasActionId = entry.actionId !== undefined;
        const hasInline = entry.inline !== undefined;
        if (hasActionId === hasInline) {
            throw new Error(
                `Flow action "${entry.id}" must define exactly one of actionId or inline`,
            );
        }

        if (
            hasActionId &&
            (typeof entry.actionId !== "string" || entry.actionId.trim().length === 0)
        ) {
            throw new Error(`Flow action "${entry.id}" must use a non-empty actionId`);
        }

        if (hasInline) {
            const inline = entry.inline;
            if (
                inline === null ||
                typeof inline !== "object" ||
                typeof inline.name !== "string" ||
                typeof inline.prompt !== "string" ||
                typeof inline.sessionType !== "string"
            ) {
                throw new Error(`Flow action "${entry.id}" must use a valid inline action`);
            }
            parseSavedSessionMode(inline.sessionMode);
        }
    }

    if (flow.inputs) {
        const inputIds = new Set<string>();
        for (const input of flow.inputs) {
            if (typeof input.id !== "string" || input.id.trim().length === 0) {
                throw new Error(`Flow "${flow.id}" has an input with an empty id`);
            }
            if (!/^[a-zA-Z0-9_-]+$/.test(input.id)) {
                throw new Error(
                    `Flow input "${input.id}" has invalid id format (use only letters, numbers, hyphens, underscores)`,
                );
            }
            if (inputIds.has(input.id)) {
                throw new Error(`Flow "${flow.id}" has duplicate input id: "${input.id}"`);
            }
            inputIds.add(input.id);
            if (typeof input.label !== "string" || input.label.trim().length === 0) {
                throw new Error(`Flow input "${input.id}" must have a non-empty label`);
            }
            if (input.type !== "text" && input.type !== "filepath") {
                throw new Error(
                    `Flow input "${input.id}" has invalid type: "${String(input.type)}"`,
                );
            }
        }
    }
}

class FlowStore {
    private flowMutations = new Map<string, Promise<void>>();

    constructor(
        private flowsDir: string,
        private flowRunsDir: string,
        private instanceId = "main",
    ) {}

    private get instanceFlowRunsDir(): string {
        return join(this.flowRunsDir, this.instanceId);
    }

    async init(): Promise<void> {
        await mkdir(this.flowsDir, { recursive: true });
        await mkdir(this.flowRunsDir, { recursive: true });
        await mkdir(this.instanceFlowRunsDir, { recursive: true });
    }

    // --- Action Definitions ---

    private get actionsFile(): string {
        return join(this.flowsDir, "actions.json");
    }

    private async readActions(): Promise<ActionDefinition[]> {
        return (await this.readJsonFile<ActionDefinition[]>(this.actionsFile)) ?? [];
    }

    async getActions(): Promise<ActionDefinition[]> {
        return this.withMutation("definitions", () => this.readActions());
    }

    /** Stores the action and returns it as stored. */
    async saveAction(action: ActionDefinition): Promise<ActionDefinition> {
        return this.withMutation("definitions", async () => {
            const actions = await this.readActions();
            const index = actions.findIndex((s) => s.id === action.id);
            const saved = withStoredMode(action, actions[index]);
            if (index >= 0) {
                actions[index] = saved;
            } else {
                actions.push(saved);
            }
            await writeJsonAtomic(this.actionsFile, actions);
            return saved;
        });
    }

    /** Applies `patch` to a stored action; null when no action has that id. */
    async updateAction(id: string, patch: ActionDefinitionPatch): Promise<ActionDefinition | null> {
        return this.withMutation("definitions", async () => {
            const actions = await this.readActions();
            const index = actions.findIndex((a) => a.id === id);
            if (index < 0) return null;
            const updated = withStoredMode({
                ...actions[index],
                ...patch,
                updatedAt: new Date().toISOString(),
            });
            actions[index] = updated;
            await writeJsonAtomic(this.actionsFile, actions);
            return updated;
        });
    }

    async deleteAction(id: string): Promise<void> {
        await this.withMutation("definitions", async () => {
            const referencingFlows = (await this.readFlows()).filter((flow) =>
                flow.actions.some((entry) => entry.actionId === id),
            );
            if (referencingFlows.length > 0) {
                throw new Error(
                    `Cannot delete action "${id}" because it is used by: ${referencingFlows.map((flow) => flow.name).join(", ")}`,
                );
            }

            const actions = await this.readActions();
            const filtered = actions.filter((s) => s.id !== id);
            await writeJsonAtomic(this.actionsFile, filtered);
        });
    }

    // --- Built-in action overrides ---
    // Entries are returned unvalidated; the built-in actions service decides
    // which are usable. Unknown entries survive writes untouched.

    private get builtinActionsFile(): string {
        return join(this.flowsDir, "builtin-actions.json");
    }

    private async readBuiltinActionOverridesStrict(): Promise<unknown[]> {
        const data = await this.readJsonFile<unknown>(this.builtinActionsFile);
        const entries: unknown[] = Array.isArray(data) ? data : [];
        return entries;
    }

    async getBuiltinActionOverrides(): Promise<unknown[]> {
        return this.withMutation("definitions", async () => {
            try {
                return await this.readBuiltinActionOverridesStrict();
            } catch (error) {
                // A hand-broken file must not take the built-ins down; defaults apply.
                if (error instanceof SyntaxError) return [];
                throw error;
            }
        });
    }

    async saveBuiltinActionOverride(override: BuiltinActionOverride): Promise<void> {
        await this.withMutation("definitions", async () => {
            const entries = (await this.readBuiltinActionOverridesStrict()).filter(
                (entry) => !hasId(entry, override.id),
            );
            entries.push(override);
            await writeJsonAtomic(this.builtinActionsFile, entries);
        });
    }

    async deleteBuiltinActionOverride(id: BuiltinActionId): Promise<void> {
        await this.withMutation("definitions", async () => {
            const entries = (await this.readBuiltinActionOverridesStrict()).filter(
                (entry) => !hasId(entry, id),
            );
            await writeJsonAtomic(this.builtinActionsFile, entries);
        });
    }

    // --- Flow Definitions ---

    private get definitionsFile(): string {
        return join(this.flowsDir, "definitions.json");
    }

    private async readFlows(): Promise<FlowDefinition[]> {
        const flows = (await this.readJsonFile<FlowDefinition[]>(this.definitionsFile)) ?? [];
        for (const flow of flows) {
            assertValidFlowDefinition(flow);
        }
        return flows;
    }

    async getFlows(): Promise<FlowDefinition[]> {
        return this.withMutation("definitions", () => this.readFlows());
    }

    async getFlowsReferencingAction(actionId: string): Promise<FlowDefinition[]> {
        const flows = await this.getFlows();
        return flows.filter((flow) => flow.actions.some((entry) => entry.actionId === actionId));
    }

    /** Stores the flow and returns it as stored. */
    async saveFlow(flow: FlowDefinition): Promise<FlowDefinition> {
        assertValidFlowDefinition(flow);
        return this.withMutation("definitions", async () => {
            const flows = await this.readFlows();
            const index = flows.findIndex((f) => f.id === flow.id);
            const stored = new Map(flows[index]?.actions.map((entry) => [entry.id, entry.inline]));
            const saved = {
                ...flow,
                actions: flow.actions.map((entry) =>
                    entry.inline
                        ? { ...entry, inline: withStoredMode(entry.inline, stored.get(entry.id)) }
                        : entry,
                ),
            };
            if (index >= 0) {
                flows[index] = saved;
            } else {
                flows.push(saved);
            }
            await writeJsonAtomic(this.definitionsFile, flows);
            return saved;
        });
    }

    /** Applies `patch` to a stored flow; null when no flow has that id. */
    async updateFlow(id: string, patch: FlowDefinitionPatch): Promise<FlowDefinition | null> {
        return this.withMutation("definitions", async () => {
            const flows = await this.readFlows();
            const index = flows.findIndex((f) => f.id === id);
            if (index < 0) return null;
            const updated = { ...flows[index], ...patch, updatedAt: new Date().toISOString() };
            flows[index] = updated;
            await writeJsonAtomic(this.definitionsFile, flows);
            return updated;
        });
    }

    async deleteFlow(id: string): Promise<void> {
        await this.withMutation("definitions", async () => {
            if (await this.hasActiveRunsForFlow(id)) {
                throw new Error(`Cannot delete flow "${id}" while it has active runs`);
            }
            const flows = await this.readFlows();
            const filtered = flows.filter((f) => f.id !== id);
            await writeJsonAtomic(this.definitionsFile, filtered);
        });
    }

    // --- Flow Runs ---

    private buildSafeRunPath(baseDir: string, ownerId: string, flowId: string): string {
        assertSafeFlowIdSegment(ownerId, "flow run ownerId");
        assertSafeFlowIdSegment(flowId, "flowId");
        const candidate = resolve(baseDir, `${ownerId}${FLOW_RUN_SEPARATOR}${flowId}.json`);
        if (dirname(candidate) !== resolve(baseDir)) {
            throw new Error(`Invalid flow run path for "${ownerId}" / "${flowId}"`);
        }
        return candidate;
    }

    private flowRunPath(ownerId: string, flowId: string): string {
        return this.buildSafeRunPath(this.instanceFlowRunsDir, ownerId, flowId);
    }

    private legacyFlowRunPath(ownerId: string, flowId: string): string {
        return this.buildSafeRunPath(this.flowRunsDir, ownerId, flowId);
    }

    async getFlowRun(ownerId: string, flowId: string): Promise<FlowRun | null> {
        if (!isSafeFlowIdSegment(ownerId) || !isSafeFlowIdSegment(flowId)) {
            return null;
        }
        const key = `${ownerId}${FLOW_RUN_SEPARATOR}${flowId}`;
        return this.withMutation(key, async () => {
            const current = await this.readJsonFile<FlowRun>(this.flowRunPath(ownerId, flowId));
            if (current || this.instanceId !== "main") return current;
            return this.readJsonFile<FlowRun>(this.legacyFlowRunPath(ownerId, flowId));
        });
    }

    async saveFlowRun(run: FlowRun): Promise<void> {
        const ownerId = getFlowRunOwnerId(run);
        const path = this.flowRunPath(ownerId, run.flowId);
        const key = `${ownerId}${FLOW_RUN_SEPARATOR}${run.flowId}`;
        await this.withMutation(key, async () => {
            await writeJsonAtomic(path, run);
        });
    }

    async deleteFlowRun(ownerId: string, flowId: string): Promise<void> {
        const currentPath = this.flowRunPath(ownerId, flowId);
        const legacyPath =
            this.instanceId === "main" ? this.legacyFlowRunPath(ownerId, flowId) : null;
        const key = `${ownerId}${FLOW_RUN_SEPARATOR}${flowId}`;
        await this.withMutation(key, async () => {
            try {
                await unlink(currentPath);
            } catch (error) {
                if (!isMissingFileError(error)) {
                    throw error;
                }
            }
            if (legacyPath) {
                try {
                    await unlink(legacyPath);
                } catch (error) {
                    if (!isMissingFileError(error)) throw error;
                }
            }
        });
    }

    private async readRunFileLenient(filePath: string): Promise<FlowRun | null> {
        try {
            return await this.readJsonFile<FlowRun>(filePath);
        } catch (error) {
            if (error instanceof SyntaxError) {
                console.warn(`Skipping corrupt flow run file ${filePath}:`, error.message);
                return null;
            }
            throw error;
        }
    }

    private async getOwnRunFiles(): Promise<string[]> {
        const files = (await readdir(this.instanceFlowRunsDir)).map((file) =>
            join(this.instanceFlowRunsDir, file),
        );
        if (this.instanceId !== "main") return files;
        const legacy = (await readdir(this.flowRunsDir, { withFileTypes: true }))
            .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
            .map((entry) => join(this.flowRunsDir, entry.name));
        return [...files, ...legacy];
    }

    private async getOwnRuns(lenient = false, ownerIdPrefix?: string): Promise<FlowRun[]> {
        const byKey = new Map<string, FlowRun>();
        const prefix =
            ownerIdPrefix !== undefined ? `${ownerIdPrefix}${FLOW_RUN_SEPARATOR}` : undefined;
        for (const file of await this.getOwnRunFiles()) {
            if (!file.endsWith(".json")) continue;
            if (prefix !== undefined && !basename(file).startsWith(prefix)) continue;
            const run = lenient
                ? await this.readRunFileLenient(file)
                : await this.readJsonFile<FlowRun>(file);
            if (!run) continue;
            let ownerId: string;
            try {
                ownerId = getFlowRunOwnerId(run);
            } catch (error) {
                if (lenient) {
                    console.warn(
                        `Skipping invalid flow run file ${file}:`,
                        error instanceof Error ? error.message : String(error),
                    );
                    continue;
                }
                throw error;
            }
            const key = `${ownerId}${FLOW_RUN_SEPARATOR}${run.flowId}`;
            if (!byKey.has(key)) byKey.set(key, run);
        }
        return [...byKey.values()];
    }

    async getFlowRunsForOwner(ownerId: string): Promise<FlowRun[]> {
        if (!isSafeFlowIdSegment(ownerId)) {
            return [];
        }
        return (await this.getOwnRuns(false, ownerId)).filter(
            (run) => getFlowRunOwnerId(run) === ownerId,
        );
    }

    async getAllActiveRuns(): Promise<FlowRun[]> {
        return (await this.getOwnRuns(true)).filter(
            (run) => run.status === "running" || run.status === "paused",
        );
    }

    private async hasActiveRunsForFlow(flowId: string): Promise<boolean> {
        let entries: Dirent[];
        try {
            entries = await readdir(this.flowRunsDir, { withFileTypes: true });
        } catch (error) {
            if (isMissingFileError(error)) {
                return false;
            }
            throw error;
        }

        const files: string[] = [];
        const legacyNames: string[] = [];
        // Legacy top-level runs belong to the main instance, and its own record
        // of the same run supersedes them (see getFlowRun).
        const mainNames = new Set<string>();
        for (const entry of entries) {
            if (entry.isFile() && entry.name.endsWith(".json")) {
                legacyNames.push(entry.name);
            } else if (entry.isDirectory()) {
                const nested = (await readdir(join(this.flowRunsDir, entry.name))).filter((file) =>
                    file.endsWith(".json"),
                );
                if (entry.name === "main") nested.forEach((file) => mainNames.add(file));
                files.push(...nested.map((file) => join(this.flowRunsDir, entry.name, file)));
            }
        }
        for (const name of legacyNames) {
            if (!mainNames.has(name)) files.push(join(this.flowRunsDir, name));
        }

        for (const file of files) {
            const run = await this.readRunFileLenient(file);
            if (!run || run.flowId !== flowId) {
                continue;
            }
            if (run.status === "running" || run.status === "paused") {
                return true;
            }
        }

        return false;
    }

    private async readJsonFile<T>(filePath: string): Promise<T | null> {
        let data: string;
        try {
            data = await readFile(filePath, "utf-8");
        } catch (error) {
            if (isMissingFileError(error)) {
                return null;
            }
            throw error;
        }

        return JSON.parse(data) as T;
    }

    // --- Mutation serialization ---

    private async withMutation<T>(key: string, mutation: () => Promise<T>): Promise<T> {
        const previous = this.flowMutations.get(key) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.catch(() => undefined).then(() => gate);
        this.flowMutations.set(key, queued);
        await previous.catch(() => undefined);
        try {
            const safeKey = key.replace(/[^a-zA-Z0-9_-]/g, "_");
            const lockTarget = join(this.flowRunsDir, `.mutation-${safeKey}`);
            const releaseFileLock = await acquireFileMutationLock(lockTarget);
            try {
                return await mutation();
            } finally {
                await releaseFileLock();
            }
        } finally {
            release();
            if (this.flowMutations.get(key) === queued) {
                this.flowMutations.delete(key);
            }
        }
    }
}

export { FlowStore };
