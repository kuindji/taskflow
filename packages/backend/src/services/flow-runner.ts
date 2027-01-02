import type {
    AgentLaunchOptions,
    FlowDefinition,
    FlowOwner,
    FlowRun,
    FlowActionEntry,
    FlowActionStatus,
    FlowArtifact,
    SavedSessionMode,
    SessionType,
    SessionRef,
} from "@taskflow/shared";
import { MASTER_OWNER_ID, MSG, isAgentType, latestArtifactsByType } from "@taskflow/shared";
import type { FlowStore } from "./flow-store";

interface SpawnSessionOpts {
    owner: FlowOwner;
    sessionType: SessionType;
    prompt: string;
    systemPrompt?: string;
    label: string;
    agentOptions?: AgentLaunchOptions;
    sessionMode?: SavedSessionMode;
    flowId: string;
    actionEntryId: string;
}

interface FlowRunnerDeps {
    flowStore: FlowStore;
    spawnSession: (opts: SpawnSessionOpts) => Promise<string>;
    /** `self`: the session asked for it, in a request that is about to be answered. */
    closeSession: (sessionId: string, opts?: { self?: boolean }) => void;
    /** Whether the session still exists, live or interrupted. */
    hasSession: (sessionId: string) => Promise<boolean>;
    /** Counts work nobody awaits, so a restart waits for it. */
    track?: (work: Promise<void>) => void;
    broadcast: (msg: { type: string; payload: unknown }) => void;
    getOwnerDescription: (owner: FlowOwner) => Promise<string>;
    /** Returns true only when the owner is confirmed absent (never when unreadable). */
    isOwnerAbsent?: (owner: FlowOwner) => Promise<boolean>;
}

interface SessionFlowMapping {
    ownerId: string;
    owner: FlowOwner;
    flowId: string;
    actionEntryId: string;
    sessionType: SessionType;
}

interface EndRunOptions {
    status: "completed" | "failed";
    // Applied only to a step whose status is currently "running". Restricted to
    // terminal outcomes: the run is ending, so leaving a step "running" or
    // "pending" would persist a finished run with an active-looking step.
    runningStepOutcome: Extract<FlowActionStatus, "completed" | "skipped" | "failed">;
    // When true, every still-pending step is marked skipped
    skipPending: boolean;
    // When true, the caller closes the current step's session itself
    callerCloses?: boolean;
}

interface RecoveredFlowStep {
    /** The step's instructions, which a chat's agent forgets when it stops. */
    systemPrompt: string;
    rollback: () => Promise<void>;
}

class FlowRunner {
    private deps: FlowRunnerDeps;
    // Maps sessionId → flow metadata for exit handling
    private sessionFlowMap = new Map<string, SessionFlowMapping>();
    // A session can exit while its launch is still registering it (the
    // lifecycle persists the session ref after spawning the PTY). Such exits
    // are held here and replayed once the launch has mapped the session.
    private launchesInFlight = 0;
    private earlyExits = new Map<string, number>();
    private ownerLocks = new Map<string, Promise<void>>();

    constructor(deps: FlowRunnerDeps) {
        this.deps = deps;
    }

    // Serializes every mutating operation for one owner. NOT re-entrant: a
    // nested call awaits a gate its own caller holds and hangs forever, so this
    // is taken at public entry points only. Private helpers stay unlocked.
    private async withOwnerLock<T>(ownerId: string, fn: () => Promise<T>): Promise<T> {
        const previous = this.ownerLocks.get(ownerId) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const queued = previous.catch(() => undefined).then(() => gate);
        this.ownerLocks.set(ownerId, queued);
        await previous.catch(() => undefined);
        try {
            return await fn();
        } finally {
            release();
            if (this.ownerLocks.get(ownerId) === queued) {
                this.ownerLocks.delete(ownerId);
            }
        }
    }

    // For a request from a step's own session. Once `accept` was called, that session
    // is closed last, also when `fn` fails: closing it first would cut off its own
    // request while the next step starts.
    private async closingCaller(
        sessionId: string,
        ownerId: string,
        fn: (accept: () => void) => Promise<void>,
    ): Promise<void> {
        let accepted = false;
        try {
            await this.withOwnerLock(ownerId, () =>
                fn(() => {
                    accepted = true;
                }),
            );
        } finally {
            if (accepted) this.deps.closeSession(sessionId, { self: true });
        }
    }

    async startFlow(
        owner: FlowOwner,
        flow: FlowDefinition,
        inputValues?: Record<string, string>,
    ): Promise<FlowRun> {
        if (flow.actions.length === 0) {
            throw new Error(`Flow "${flow.id}" must define at least one action`);
        }

        if (flow.inputs && flow.inputs.length > 0) {
            for (const input of flow.inputs) {
                const value = inputValues?.[input.id];
                if (typeof value !== "string" || value.trim().length === 0) {
                    throw new Error(`Missing required flow input: "${input.id}"`);
                }
            }
        }

        const ownerId = this.getOwnerId(owner);

        return this.withOwnerLock(ownerId, async () => {
            await this.assertNoOtherActiveRun(ownerId);

            // Overwrite only terminal runs; active runs are blocked above
            const existingRun = await this.deps.flowStore.getFlowRun(ownerId, flow.id);
            if (existingRun) {
                if (existingRun.status === "running" || existingRun.status === "paused") {
                    throw new Error(`Flow "${flow.id}" is still active on owner "${ownerId}"`);
                }
                await this.deps.flowStore.deleteFlowRun(ownerId, flow.id);
            }

            const run: FlowRun = {
                ...owner,
                flowId: flow.id,
                status: "running",
                currentActionIndex: 0,
                actions: flow.actions.map((s) => ({
                    actionEntryId: s.id,
                    status: "pending",
                })),
                artifacts: [],
                inputValues: flow.inputs && flow.inputs.length > 0 ? inputValues : undefined,
                loop: flow.loop ? true : undefined,
                iteration: flow.loop ? 1 : undefined,
                startedAt: new Date().toISOString(),
            };

            run.actions[0].status = "running";
            run.actions[0].startedAt = new Date().toISOString();
            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);

            await this.launchActionWithRecovery(owner, flow, run, 0);
            return run;
        });
    }

    async handleActionComplete(ownerId: string, flowId: string, sessionId: string): Promise<void> {
        return this.closingCaller(sessionId, ownerId, async (accept) => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run || run.status !== "running") return;

            const currentAction = run.actions[run.currentActionIndex];
            if (!currentAction || currentAction.sessionId !== sessionId) return;

            accept();
            currentAction.status = "completed";
            currentAction.completedAt = new Date().toISOString();
            this.sessionFlowMap.delete(sessionId);
            currentAction.sessionId = undefined;

            await this.advanceOrComplete(run);
        });
    }

    // Ends the run from any step, looped or not, and closes the calling session.
    async completeFlow(ownerId: string, flowId: string, sessionId: string): Promise<void> {
        return this.closingCaller(sessionId, ownerId, async (accept) => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run) return;

            // Only the session running the current step may end the flow, so a
            // stale session cannot kill a live run.
            const currentAction = run.actions[run.currentActionIndex];
            if (!currentAction || currentAction.sessionId !== sessionId) return;

            // Older finite runs could complete without closing or clearing their
            // final session. Let that session clean itself up if it later calls
            // flow complete.
            if (run.status === "completed") {
                accept();
                this.sessionFlowMap.delete(sessionId);
                currentAction.sessionId = undefined;
                await this.deps.flowStore.saveFlowRun(run);
                this.broadcastUpdate(run);
                return;
            }
            if (run.status !== "running") return;

            accept();
            await this.endRun(run, {
                status: "completed",
                runningStepOutcome: "completed",
                skipPending: true,
                callerCloses: true,
            });
        });
    }

    async skipAction(ownerId: string, flowId: string): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run || run.status !== "running") return;

            const currentAction = run.actions[run.currentActionIndex];
            if (currentAction) {
                if (currentAction.sessionId) {
                    this.deps.closeSession(currentAction.sessionId);
                    this.sessionFlowMap.delete(currentAction.sessionId);
                    currentAction.sessionId = undefined;
                }
                currentAction.status = "skipped";
                currentAction.completedAt = new Date().toISOString();
            }

            await this.advanceOrComplete(run);
        });
    }

    async jumpToAction(ownerId: string, flowId: string, targetIndex: number): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run) return;

            if (targetIndex < 0 || targetIndex >= run.actions.length) {
                throw new Error(`Invalid action index: ${targetIndex}`);
            }
            // Jumping reopens an ended run, so it must respect the one active
            // flow per owner rule that startFlow enforces.
            await this.assertNoOtherActiveRun(ownerId, flowId);

            const currentActionIndex = run.currentActionIndex;
            const currentAction = run.actions[currentActionIndex];
            if (currentAction?.sessionId) {
                this.deps.closeSession(currentAction.sessionId);
                this.sessionFlowMap.delete(currentAction.sessionId);
                currentAction.sessionId = undefined;
            }

            for (let i = targetIndex; i < run.actions.length; i++) {
                this.resetActionState(run.actions[i]);
            }

            if (targetIndex > currentActionIndex) {
                const skippedAt = new Date().toISOString();
                for (let i = currentActionIndex; i < targetIndex; i++) {
                    if (
                        run.actions[i].status === "running" ||
                        run.actions[i].status === "pending"
                    ) {
                        run.actions[i].status = "skipped";
                        run.actions[i].completedAt = skippedAt;
                        run.actions[i].sessionId = undefined;
                    }
                }
            }

            run.currentActionIndex = targetIndex;
            run.actions[targetIndex].status = "running";
            run.actions[targetIndex].startedAt = new Date().toISOString();

            const resetActionEntryIds = new Set(
                run.actions.slice(targetIndex).map((action) => action.actionEntryId),
            );
            run.artifacts = run.artifacts.filter(
                (artifact) => !resetActionEntryIds.has(artifact.actionEntryId),
            );
            run.status = "running";

            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);

            const owner = this.ownerFromRun(run);
            await this.launchPersistedActionWithRecovery(owner, flowId, run, targetIndex);
        });
    }

    async pauseFlow(ownerId: string, flowId: string): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run || run.status !== "running") return;

            const currentAction = run.actions[run.currentActionIndex];
            if (currentAction?.sessionId) {
                this.deps.closeSession(currentAction.sessionId);
                this.sessionFlowMap.delete(currentAction.sessionId);
                currentAction.sessionId = undefined;
            }

            run.status = "paused";
            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);
        });
    }

    async resumeFlow(ownerId: string, flowId: string): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run || run.status !== "paused") return;
            const pausedAction = run.actions[run.currentActionIndex];
            // One that was closed since can't be resumed any more: then the step starts again.
            if (
                pausedAction?.status === "running" &&
                pausedAction.sessionId &&
                (await this.deps.hasSession(pausedAction.sessionId))
            ) {
                throw new Error("Resume the interrupted agent session from its tab");
            }

            run.status = "running";
            run.actions[run.currentActionIndex].status = "running";
            run.actions[run.currentActionIndex].startedAt = new Date().toISOString();
            run.actions[run.currentActionIndex].completedAt = undefined;
            run.actions[run.currentActionIndex].sessionId = undefined;
            // Drop whatever the interrupted attempt saved for the action being
            // retried, since it never finished. On a looped run only this
            // iteration's output counts as partial: artifacts are carried across
            // the wrap on purpose, so a value stamped with an earlier iteration
            // is a completed one the retried action may be about to read.
            const retriedEntryId = run.actions[run.currentActionIndex].actionEntryId;
            const currentIteration = run.iteration;
            run.artifacts = run.artifacts.filter((artifact) => {
                if (artifact.actionEntryId !== retriedEntryId) return true;
                if (run.loop !== true || currentIteration === undefined) return false;
                // Keep only a value stamped with an *earlier* iteration, which is a
                // completed one carried across the wrap. An unstamped artifact cannot
                // be distinguished from this attempt's partial output, so it is
                // dropped like any other partial rather than trusted as finished.
                return artifact.iteration !== undefined && artifact.iteration < currentIteration;
            });
            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);

            const owner = this.ownerFromRun(run);
            await this.launchPersistedActionWithRecovery(
                owner,
                flowId,
                run,
                run.currentActionIndex,
            );
        });
    }

    async stopFlow(ownerId: string, flowId: string): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run) return;
            // Stopping an already-ended run must not rewrite it. Without this,
            // a second Stop on a finished looped run bumps completedAt and
            // re-broadcasts; on a failed run it would flip it to completed.
            if (run.status !== "running" && run.status !== "paused") return;
            if (run.loop) {
                // Stopping a loop is its normal ending, not an error: a looped
                // run has no last action to finish on, so Stop is how it ends.
                // The exception is a loop already paused *on a failed action* —
                // that run stopped making progress because of the failure, so it
                // ends failed, the same outcome a finite run reports in exactly
                // that situation. Only the current action is consulted: an
                // earlier failed action can be one the user deliberately jumped
                // past (jumpToAction leaves it failed and keeps the run going).
                const currentAction = run.actions[run.currentActionIndex];
                await this.endRun(run, {
                    status: currentAction?.status === "failed" ? "failed" : "completed",
                    runningStepOutcome: "skipped",
                    skipPending: true,
                });
                return;
            }
            await this.failFlow(run);
        });
    }

    async handleSessionExit(sessionId: string, exitCode: number): Promise<void> {
        // The mapping lookup stays outside the lock: it is what supplies the
        // owner key, and it is a synchronous read of an in-memory map.
        const mapping = this.sessionFlowMap.get(sessionId);
        if (!mapping) {
            if (this.launchesInFlight > 0) this.earlyExits.set(sessionId, exitCode);
            return;
        }

        const { ownerId, flowId, sessionType } = mapping;
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run) return;

            const currentAction = run.actions[run.currentActionIndex];
            if (!currentAction || currentAction.sessionId !== sessionId) return;

            // Already completed via action complete signal — ignore
            if (currentAction.status === "completed" || currentAction.status === "skipped") {
                this.sessionFlowMap.delete(sessionId);
                return;
            }

            if (sessionType === "shell" && exitCode === 0) {
                // Shell actions auto-complete on clean exit
                currentAction.status = "completed";
                currentAction.completedAt = new Date().toISOString();
                if (run.loop) {
                    // Match the agent path: a looped step keeps no session id.
                    // The process is already gone, so there is nothing to close.
                    currentAction.sessionId = undefined;
                }
                this.sessionFlowMap.delete(sessionId);
                await this.advanceOrComplete(run);
            } else if (run.status === "paused") {
                // Flow was paused — don't mark as failed, just clean up
                this.sessionFlowMap.delete(sessionId);
            } else {
                // Agent exited without signaling complete — fail the action, pause the flow
                currentAction.status = "failed";
                currentAction.completedAt = new Date().toISOString();
                run.status = "paused";
                this.sessionFlowMap.delete(sessionId);
                await this.deps.flowStore.saveFlowRun(run);
                this.broadcastUpdate(run);
            }
        });
    }

    async recoverInterruptedRuns(recoverableSessionIds?: ReadonlySet<string>): Promise<void> {
        for (const run of await this.deps.flowStore.getAllActiveRuns()) {
            const owner = this.ownerFromRun(run);
            if (this.deps.isOwnerAbsent && (await this.deps.isOwnerAbsent(owner))) {
                const ownerId = this.getOwnerId(owner);
                await this.failFlowByIds(ownerId, run.flowId);
                continue;
            }
            if (run.status !== "running") continue;
            run.status = "paused";
            const action = run.actions[run.currentActionIndex];
            if (
                action?.status === "running" &&
                (!action.sessionId ||
                    (recoverableSessionIds && !recoverableSessionIds.has(action.sessionId)))
            ) {
                action.status = "failed";
                action.completedAt = new Date().toISOString();
                action.sessionId = undefined;
            }
            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);
        }
    }

    /** Sets the run going again. `rollback` pauses it, for when the session doesn't start. */
    async prepareInterruptedSessionResume(
        session: SessionRef,
    ): Promise<RecoveredFlowStep | undefined> {
        if (!session.flow || !isAgentType(session.type)) return undefined;
        const sessionType = session.type;
        const { flowId, actionEntryId } = session.flow;
        const runs = await this.deps.flowStore.getAllActiveRuns();
        const run = runs.find(
            (candidate) =>
                candidate.flowId === flowId &&
                candidate.actions[candidate.currentActionIndex]?.actionEntryId === actionEntryId &&
                candidate.actions[candidate.currentActionIndex]?.sessionId === session.id,
        );
        if (!run) throw new Error("Interrupted flow run not found for this session");
        const owner = this.ownerFromRun(run);
        const ownerId = this.getOwnerId(owner);

        await this.withOwnerLock(ownerId, async () => {
            const current = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            const action = current?.actions[current.currentActionIndex];
            if (
                !current ||
                current.status !== "paused" ||
                action?.actionEntryId !== actionEntryId ||
                action.sessionId !== session.id
            ) {
                throw new Error("Flow is no longer waiting for this interrupted session");
            }
            current.status = "running";
            this.sessionFlowMap.set(session.id, {
                ownerId,
                owner,
                flowId,
                actionEntryId,
                sessionType,
            });
            await this.deps.flowStore.saveFlowRun(current);
            this.broadcastUpdate(current);
        });

        const rollback = async () => {
            await this.withOwnerLock(ownerId, async () => {
                this.sessionFlowMap.delete(session.id);
                const current = await this.deps.flowStore.getFlowRun(ownerId, flowId);
                const action = current?.actions[current.currentActionIndex];
                if (current?.status === "running" && action?.sessionId === session.id) {
                    current.status = "paused";
                    await this.deps.flowStore.saveFlowRun(current);
                    this.broadcastUpdate(current);
                }
            });
        };
        try {
            return { systemPrompt: await this.buildStepInstructions(owner, run), rollback };
        } catch (error) {
            await rollback();
            throw error;
        }
    }

    async saveArtifact(
        ownerId: string,
        flowId: string,
        actionEntryId: string,
        sessionId: string,
        artifact: Omit<FlowArtifact, "actionEntryId" | "iteration" | "createdAt">,
    ): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run) throw new Error("No flow run found");
            if (run.status !== "running") throw new Error("Flow run is not active");

            const currentAction = run.actions[run.currentActionIndex];
            if (!currentAction || currentAction.status !== "running") {
                throw new Error("No running action available for artifact save");
            }
            if (currentAction.actionEntryId !== actionEntryId) {
                throw new Error("Artifacts can only be saved for the current action");
            }
            if (!currentAction.sessionId || currentAction.sessionId !== sessionId) {
                throw new Error("Artifacts can only be saved by the active action session");
            }

            const hasPath = artifact.path !== undefined;
            const hasText = artifact.text !== undefined;
            if (hasPath === hasText) {
                throw new Error("Artifact must include exactly one of path or text");
            }

            // Re-saving the same artifact type for the same action replaces the older value
            run.artifacts = run.artifacts.filter(
                (existing) =>
                    !(existing.actionEntryId === actionEntryId && existing.type === artifact.type),
            );

            run.artifacts.push({
                ...artifact,
                actionEntryId,
                // Undefined on a non-looped run, which has no iterations.
                iteration: run.iteration,
                createdAt: new Date().toISOString(),
            });
            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);
        });
    }

    // One entry per type, newest write wins. Storage keys artifacts by
    // (actionEntryId, type), so a later action saving a type another action
    // already used adds a second row; readers must not see the shadowed one.
    // latestArtifactsByType builds its own array, so the run's list is untouched.
    getArtifacts(run: FlowRun, type?: string): FlowArtifact[] {
        const artifacts = type ? run.artifacts.filter((a) => a.type === type) : run.artifacts;
        return latestArtifactsByType(artifacts);
    }

    async failFlowByIds(ownerId: string, flowId: string): Promise<void> {
        return this.withOwnerLock(ownerId, async () => {
            const run = await this.deps.flowStore.getFlowRun(ownerId, flowId);
            if (!run) return;
            await this.failFlow(run);
        });
    }

    // --- Private helpers ---

    private getOwnerId(owner: FlowOwner): string {
        if (owner.taskId) return owner.taskId;
        if (owner.projectId) return owner.projectId;
        if (owner.master) return MASTER_OWNER_ID;
        throw new Error("FlowOwner must have taskId, projectId, or master");
    }

    private async assertNoOtherActiveRun(ownerId: string, exceptFlowId?: string): Promise<void> {
        const runs = await this.deps.flowStore.getFlowRunsForOwner(ownerId);
        const activeRun = runs.find(
            (r) => r.flowId !== exceptFlowId && (r.status === "running" || r.status === "paused"),
        );
        if (activeRun) {
            throw new Error(`Owner already has an active flow: ${activeRun.flowId}`);
        }
    }

    private ownerFromRun(run: FlowRun): FlowOwner {
        if (run.taskId) return { taskId: run.taskId };
        if (run.projectId) return { projectId: run.projectId };
        if (run.master) return { master: true };
        throw new Error("FlowRun must have taskId, projectId, or master");
    }

    private async failFlow(run: FlowRun): Promise<void> {
        await this.endRun(run, {
            status: "failed",
            runningStepOutcome: "failed",
            skipPending: false,
        });
    }

    private async endRun(run: FlowRun, opts: EndRunOptions): Promise<void> {
        const currentAction = run.actions[run.currentActionIndex];
        if (currentAction?.sessionId) {
            // Drop the mapping before closing: handleSessionExit returns early
            // on a missing mapping, which makes the async exit inert.
            this.sessionFlowMap.delete(currentAction.sessionId);
            if (!opts.callerCloses) this.deps.closeSession(currentAction.sessionId);
            currentAction.sessionId = undefined;
        }
        if (currentAction?.status === "running") {
            currentAction.status = opts.runningStepOutcome;
            currentAction.completedAt = new Date().toISOString();
        }
        if (opts.skipPending) {
            const skippedAt = new Date().toISOString();
            for (const action of run.actions) {
                if (action.status === "pending") {
                    action.status = "skipped";
                    action.completedAt = skippedAt;
                }
            }
        }

        run.status = opts.status;
        run.completedAt = new Date().toISOString();
        await this.deps.flowStore.saveFlowRun(run);
        this.broadcastUpdate(run);
    }

    private async advanceOrComplete(run: FlowRun): Promise<void> {
        const nextIndex = run.currentActionIndex + 1;
        if (nextIndex >= run.actions.length) {
            if (run.loop) {
                await this.startNextIteration(run);
                return;
            }
            run.status = "completed";
            run.completedAt = new Date().toISOString();
            await this.deps.flowStore.saveFlowRun(run);
            this.broadcastUpdate(run);
            return;
        }

        run.currentActionIndex = nextIndex;
        run.actions[nextIndex].status = "running";
        run.actions[nextIndex].startedAt = new Date().toISOString();
        await this.deps.flowStore.saveFlowRun(run);
        this.broadcastUpdate(run);

        const owner = this.ownerFromRun(run);
        await this.launchPersistedActionWithRecovery(owner, run.flowId, run, nextIndex);
    }

    // Runs inside the owner lock already held by the public caller, via the
    // unlocked advanceOrComplete. It must not take the lock itself.
    private async startNextIteration(run: FlowRun): Promise<void> {
        for (const action of run.actions) {
            this.resetActionState(action);
        }
        // Artifacts and inputValues are deliberately preserved across the wrap.
        run.iteration = (run.iteration ?? 1) + 1;
        run.currentActionIndex = 0;
        run.actions[0].status = "running";
        run.actions[0].startedAt = new Date().toISOString();
        await this.deps.flowStore.saveFlowRun(run);
        this.broadcastUpdate(run);

        const owner = this.ownerFromRun(run);
        await this.launchPersistedActionWithRecovery(owner, run.flowId, run, 0);
    }

    private async launchAction(
        owner: FlowOwner,
        flow: FlowDefinition,
        run: FlowRun,
        actionIndex: number,
    ): Promise<void> {
        // The run keeps the step list it started with; the definition may have
        // been edited since, so find the step by id rather than by position.
        const actionEntryId = run.actions[actionIndex].actionEntryId;
        const actionEntry = flow.actions.find((entry) => entry.id === actionEntryId);
        if (!actionEntry) {
            throw new Error(
                `Flow "${flow.id}" no longer has action "${actionEntryId}"; skip it or jump to another action`,
            );
        }

        const resolved = await this.resolveAction(actionEntry);
        // Persisted flows may reference removed agent types; fail the action
        // with a clear message instead of letting the spawn path throw later.
        if (resolved.sessionType !== "shell" && !isAgentType(resolved.sessionType)) {
            throw new Error(
                `Action "${resolved.name}" uses unsupported agent type: ${String(resolved.sessionType)}`,
            );
        }
        const systemPrompt = await this.buildStepInstructions(owner, run);

        const ownerId = this.getOwnerId(owner);
        let sessionId: string;
        let earlyExitCode: number | undefined;
        this.launchesInFlight++;
        try {
            sessionId = await this.deps.spawnSession({
                owner,
                sessionType: resolved.sessionType,
                prompt: resolved.prompt,
                systemPrompt,
                label: actionEntry.label ?? resolved.name,
                agentOptions: resolved.agentOptions,
                sessionMode: resolved.sessionMode,
                flowId: flow.id,
                actionEntryId: actionEntry.id,
            });
            earlyExitCode = this.earlyExits.get(sessionId);
            this.earlyExits.delete(sessionId);
        } finally {
            if (--this.launchesInFlight === 0) this.earlyExits.clear();
        }

        this.sessionFlowMap.set(sessionId, {
            ownerId,
            owner,
            flowId: flow.id,
            actionEntryId: actionEntry.id,
            sessionType: resolved.sessionType,
        });
        run.actions[actionIndex].sessionId = sessionId;
        await this.deps.flowStore.saveFlowRun(run);
        this.broadcastUpdate(run);
        // Launches run under the owner lock, so the replay waits until the run
        // that records this session is saved.
        if (earlyExitCode !== undefined) {
            const replay = this.handleSessionExit(sessionId, earlyExitCode);
            this.deps.track?.(replay);
        }
    }

    private async launchActionWithRecovery(
        owner: FlowOwner,
        flow: FlowDefinition,
        run: FlowRun,
        actionIndex: number,
    ): Promise<void> {
        try {
            await this.launchAction(owner, flow, run, actionIndex);
        } catch (error) {
            await this.markActionLaunchFailed(run, actionIndex);
            throw error;
        }
    }

    private async launchPersistedActionWithRecovery(
        owner: FlowOwner,
        flowId: string,
        run: FlowRun,
        actionIndex: number,
    ): Promise<void> {
        try {
            const flow = await this.requireFlowDefinition(flowId);
            await this.launchAction(owner, flow, run, actionIndex);
        } catch (error) {
            await this.markActionLaunchFailed(run, actionIndex);
            throw error;
        }
    }

    private async resolveAction(entry: FlowActionEntry): Promise<{
        name: string;
        prompt: string;
        sessionType: SessionType;
        agentOptions?: AgentLaunchOptions;
        sessionMode?: SavedSessionMode;
    }> {
        if (entry.inline) {
            return entry.inline;
        }
        if (entry.actionId) {
            const actions = await this.deps.flowStore.getActions();
            const action = actions.find((s) => s.id === entry.actionId);
            if (!action) throw new Error(`Action definition not found: ${entry.actionId}`);
            return action;
        }
        throw new Error(`FlowActionEntry has neither actionId nor inline: ${entry.id}`);
    }

    private async resolveFlowDefinition(flowId: string): Promise<FlowDefinition | null> {
        const flows = await this.deps.flowStore.getFlows();
        return flows.find((f) => f.id === flowId) ?? null;
    }

    private async requireFlowDefinition(flowId: string): Promise<FlowDefinition> {
        const flow = await this.resolveFlowDefinition(flowId);
        if (!flow) {
            throw new Error(`Flow definition not found: ${flowId}`);
        }
        return flow;
    }

    private async markActionLaunchFailed(run: FlowRun, actionIndex: number): Promise<void> {
        const action = run.actions[actionIndex];
        if (action) {
            action.status = "failed";
            action.completedAt = new Date().toISOString();
            action.sessionId = undefined;
        }
        run.status = "paused";
        await this.deps.flowStore.saveFlowRun(run);
        this.broadcastUpdate(run);
    }

    private resetActionState(action: FlowRun["actions"][number]): void {
        action.status = "pending";
        action.sessionId = undefined;
        action.startedAt = undefined;
        action.completedAt = undefined;
    }

    private async buildStepInstructions(owner: FlowOwner, run: FlowRun): Promise<string> {
        const ownerDescription = await this.deps.getOwnerDescription(owner);
        const descriptionHeader = owner.projectId ? "Project Description" : "Task Description";
        const sections = [
            `## ${descriptionHeader}\n\n${ownerDescription}`,
            `## Taskflow CLI`,
            `Use \`taskflow-cli task\` to read task info and logs.`,
            `Use \`taskflow-cli artifact list\` to see available artifacts from prior actions.`,
            `Use \`taskflow-cli artifact get <type>\` to retrieve a specific artifact.`,
            `Use \`taskflow-cli flow input\` to list all flow input values.`,
            `Use \`taskflow-cli flow input <id>\` to get a specific input value.`,
            `When you have completed this action, run \`taskflow-cli action complete\`.`,
        ];

        if (run.loop) {
            sections.push(
                [
                    `## Loop`,
                    `This flow is a loop. After its last action completes it restarts from the first action with the same inputs, and artifacts carry over between iterations. You are in iteration ${run.iteration ?? 1}.`,
                    `Run \`taskflow-cli action complete\` to finish this action and move to the next one.`,
                    `Run \`taskflow-cli flow complete\` to end the whole loop immediately.`,
                    `Reuse the same artifact \`<type>\` names on every iteration instead of inventing per-iteration names. Saving a \`<type>\` again replaces the previous value under that label, so a carried-over artifact is readable only until something overwrites it — fold anything you still need into the new value.`,
                ].join("\n\n"),
            );
        }

        return sections.join("\n\n");
    }

    private broadcastUpdate(run: FlowRun): void {
        this.deps.broadcast({
            type: MSG.FLOW_RUN_UPDATED,
            payload: run,
        });
    }
}

export { FlowRunner };
export type { SpawnSessionOpts, FlowRunnerDeps, RecoveredFlowStep };
