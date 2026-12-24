import { stat } from "fs/promises";
import { isAbsolute } from "path";
import type { ApiRouter } from "../router";
import type { TaskStore } from "../../services/task-store";
import type {
    ActionDefinitionPatch,
    FlowDefinitionPatch,
    FlowStore,
} from "../../services/flow-store";
import type { FlowRunner } from "../../services/flow-runner";
import type { ScheduleStore } from "../../services/schedule-store";
import { availableAgentTypes } from "../../services/runtime-detector";
import { ForbiddenError } from "../../services/errors";
import { getActionInUseError } from "../../services/action-usage";
import { savedModeError } from "../../services/saved-mode-storage";
import {
    MASTER_OWNER_ID,
    isAgentType,
    isSavedSessionMode,
    savedModeLaunch,
    type ActionDefinition,
    type AgentAvailability,
    type FlowDefinition,
    type WsEvent,
} from "@taskflow/shared";
import type { CreateSessionOpts } from "../../services/session-lifecycle";
import { starterSessionId } from "../starter-session";
import { jsonResponse, errorResponse } from "./response-helpers";

/** Artifact route params, decoded: the router matches them raw. Null when malformed. */
function decodeArtifactAddress(
    params: Record<string, string>,
): { ownerId: string; flowId: string; type: string } | null {
    try {
        return {
            ownerId: decodeURIComponent(params.ownerId),
            flowId: decodeURIComponent(params.flowId),
            type: decodeURIComponent(params.type),
        };
    } catch {
        return null;
    }
}

interface FlowRouteDeps {
    apiRouter: ApiRouter;
    taskStore: TaskStore;
    flowStore: FlowStore;
    flowRunner: FlowRunner;
    scheduleStore: ScheduleStore;
    broadcast: (event: WsEvent) => void;
    agents: AgentAvailability[];
    sessionLifecycle: {
        createSession: (opts: CreateSessionOpts) => Promise<string>;
    };
}

/**
 * The run a flow-context CLI call names: its task, its project, or, for a flow
 * started in the master workspace (whose sessions have neither), `master: true`.
 */
function flowRunOwnerId(body: Record<string, unknown>): string | undefined {
    if (typeof body.taskId === "string") return body.taskId;
    if (typeof body.projectId === "string") return body.projectId;
    if (body.master === true) return MASTER_OWNER_ID;
    return undefined;
}

function registerFlowRoutes(deps: FlowRouteDeps): void {
    const { apiRouter, taskStore, flowStore, flowRunner, scheduleStore, agents, sessionLifecycle } =
        deps;

    // --- Flow action completion ---

    apiRouter.register("POST", "/api/flow/action-complete", async (req) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { flowId, sessionId } = body;
        const ownerId = flowRunOwnerId(body);
        if (!ownerId || typeof flowId !== "string" || typeof sessionId !== "string") {
            return errorResponse(
                "Fields flowId, sessionId, and one of taskId/projectId/master are required",
                400,
            );
        }

        try {
            await flowRunner.handleActionComplete(ownerId, flowId, sessionId);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flow/action-complete failed:", err);
            return errorResponse(message, 500);
        }
    });

    // --- Flow completion (ends the whole run from any action) ---

    apiRouter.register("POST", "/api/flow/complete", async (req) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { flowId, sessionId } = body;
        const ownerId = flowRunOwnerId(body);
        if (!ownerId || typeof flowId !== "string" || typeof sessionId !== "string") {
            return errorResponse(
                "Fields flowId, sessionId, and one of taskId/projectId/master are required",
                400,
            );
        }

        try {
            await flowRunner.completeFlow(ownerId, flowId, sessionId);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flow/complete failed:", err);
            return errorResponse(message, 500);
        }
    });

    // --- Flow artifacts ---

    apiRouter.register("POST", "/api/flow/artifact", async (req) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { flowId, actionEntryId, sessionId, type, path, text } = body;
        const ownerId = flowRunOwnerId(body);
        if (
            !ownerId ||
            typeof flowId !== "string" ||
            typeof actionEntryId !== "string" ||
            typeof sessionId !== "string" ||
            typeof type !== "string"
        ) {
            return errorResponse(
                "Fields flowId, actionEntryId, sessionId, type, and one of taskId/projectId/master are required",
                400,
            );
        }

        const hasPath = typeof path === "string";
        const hasText = typeof text === "string";
        if (hasPath === hasText) {
            return errorResponse("Exactly one of path or text is required", 400);
        }

        try {
            await flowRunner.saveArtifact(ownerId, flowId, actionEntryId, sessionId, {
                type,
                path: hasPath ? path : undefined,
                text: hasText ? text : undefined,
            });
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            if (message === "No flow run found") {
                return errorResponse(message, 404);
            }
            if (
                message === "Flow run is not active" ||
                message === "No running action available for artifact save" ||
                message === "Artifacts can only be saved for the current action" ||
                message === "Artifacts can only be saved by the active action session" ||
                message === "Artifact must include exactly one of path or text"
            ) {
                return errorResponse(message, 409);
            }
            console.error("[api] POST /api/flow/artifact failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("GET", "/api/flow/artifact/:ownerId/:flowId", async (_req, params) => {
        const run = await flowStore.getFlowRun(params.ownerId, params.flowId);
        if (!run) return errorResponse("Flow run not found", 404);
        return jsonResponse({ artifacts: flowRunner.getArtifacts(run) });
    });

    // The type is a free-form label ("code review"), so it arrives encoded.
    apiRouter.register("GET", "/api/flow/artifact/:ownerId/:flowId/:type", async (_req, params) => {
        const address = decodeArtifactAddress(params);
        if (!address) return errorResponse("Malformed artifact address", 400);
        const run = await flowStore.getFlowRun(address.ownerId, address.flowId);
        if (!run) return errorResponse("Flow run not found", 404);
        const artifacts = flowRunner.getArtifacts(run, address.type);
        if (artifacts.length === 0) return errorResponse("Artifact not found", 404);
        return jsonResponse(artifacts[0]);
    });

    /**
     * The bytes of a file artifact, for a client that may be on another machine.
     * Authorised by "this path was registered as an artifact of this run", not by
     * workspace containment: an agent may save an artifact anywhere, e.g. `/tmp`.
     */
    apiRouter.register(
        "GET",
        "/api/flow/artifact/:ownerId/:flowId/:type/raw",
        async (_req, params) => {
            const address = decodeArtifactAddress(params);
            if (!address) return errorResponse("Malformed artifact address", 400);
            const { ownerId, flowId, type } = address;

            const run = await flowStore.getFlowRun(ownerId, flowId);
            if (!run) return errorResponse("Flow run not found", 404);
            const [artifact] = flowRunner.getArtifacts(run, type);
            if (!artifact) return errorResponse("Artifact not found", 404);
            if (artifact.path === undefined) return errorResponse("Artifact is not a file", 404);
            // A relative path names no file without the saving session's directory.
            if (!isAbsolute(artifact.path)) {
                return errorResponse("Artifact path is not absolute", 404);
            }

            try {
                if (!(await stat(artifact.path)).isFile()) {
                    return errorResponse("Artifact is not a file", 404);
                }
            } catch {
                return errorResponse("Artifact file not found", 404);
            }

            return new Response(Bun.file(artifact.path), {
                headers: {
                    "Content-Type": "application/octet-stream",
                    "Content-Disposition": "attachment",
                    "X-Content-Type-Options": "nosniff",
                    "Cache-Control": "no-cache",
                },
            });
        },
    );

    // --- Flow input values ---

    apiRouter.register("GET", "/api/flow/input/:ownerId/:flowId", async (_req, params) => {
        const run = await flowStore.getFlowRun(params.ownerId, params.flowId);
        if (!run) return errorResponse("Flow run not found", 404);
        return jsonResponse({ inputValues: run.inputValues ?? {} });
    });

    apiRouter.register("GET", "/api/flow/input/:ownerId/:flowId/:inputId", async (_req, params) => {
        const run = await flowStore.getFlowRun(params.ownerId, params.flowId);
        if (!run) return errorResponse("Flow run not found", 404);
        const value = run.inputValues?.[params.inputId];
        if (value === undefined) {
            return errorResponse(`Input "${params.inputId}" not found`, 404);
        }
        // Return plain text for easy CLI consumption (no JSON parsing needed)
        return new Response(value, {
            status: 200,
            headers: { "Content-Type": "text/plain" },
        });
    });

    // ── Flow definitions CRUD ──────────────────────────────────────

    apiRouter.register("GET", "/api/flows", async () => {
        return jsonResponse({ flows: await flowStore.getFlows() });
    });

    apiRouter.register("GET", "/api/flow-actions", async () => {
        return jsonResponse({ actions: await flowStore.getActions() });
    });

    apiRouter.register("POST", "/api/flows", async (req) => {
        let body: FlowDefinition;
        try {
            body = (await req.json()) as FlowDefinition;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        try {
            return jsonResponse(await flowStore.saveFlow(body), 201);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/flow-actions", async (req) => {
        let body: ActionDefinition;
        try {
            body = (await req.json()) as ActionDefinition;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        const modeError = savedModeError(body.sessionMode);
        if (modeError) return errorResponse(modeError, 400);
        try {
            return jsonResponse(await flowStore.saveAction(body), 201);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flow-actions failed:", err);
            return errorResponse(message, 500);
        }
    });

    // Single-definition reads and partial updates, so taskflow-cli never has
    // to pick an object out of the list or merge JSON itself.
    apiRouter.register("GET", "/api/flows/:id", async (_req, params) => {
        const flow = (await flowStore.getFlows()).find((f) => f.id === params.id);
        return flow ? jsonResponse(flow) : errorResponse(`Flow not found: ${params.id}`, 404);
    });

    apiRouter.register("GET", "/api/flow-actions/:id", async (_req, params) => {
        const action = (await flowStore.getActions()).find((a) => a.id === params.id);
        return action ? jsonResponse(action) : errorResponse(`Action not found: ${params.id}`, 404);
    });

    apiRouter.register("PATCH", "/api/flows/:id", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        const patch: FlowDefinitionPatch = {};
        for (const key of ["name", "description"] as const) {
            if (body[key] === undefined) continue;
            const value = body[key];
            if (typeof value !== "string") return errorResponse(`${key} must be a string`, 400);
            patch[key] = value;
        }
        if (Object.keys(patch).length === 0) return errorResponse("No update fields provided", 400);
        try {
            const flow = await flowStore.updateFlow(params.id, patch);
            return flow ? jsonResponse(flow) : errorResponse(`Flow not found: ${params.id}`, 404);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] PATCH /api/flows/:id failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("PATCH", "/api/flow-actions/:id", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }
        const patch: ActionDefinitionPatch = {};
        for (const key of ["name", "prompt"] as const) {
            if (body[key] === undefined) continue;
            const value = body[key];
            if (typeof value !== "string") return errorResponse(`${key} must be a string`, 400);
            patch[key] = value;
        }
        if (body.sessionType !== undefined) {
            const sessionType = body.sessionType;
            if (sessionType !== "shell" && !isAgentType(sessionType)) {
                return errorResponse(`Unknown session type: ${JSON.stringify(sessionType)}`, 400);
            }
            patch.sessionType = sessionType;
        }
        const modeError = savedModeError(body.sessionMode);
        if (modeError) return errorResponse(modeError, 400);
        if (isSavedSessionMode(body.sessionMode)) patch.sessionMode = body.sessionMode;
        if (body.standalone !== undefined) {
            if (typeof body.standalone !== "boolean") {
                return errorResponse("standalone must be a boolean", 400);
            }
            patch.standalone = body.standalone;
        }
        if (Object.keys(patch).length === 0) return errorResponse("No update fields provided", 400);
        try {
            const action = await flowStore.updateAction(params.id, patch);
            return action
                ? jsonResponse(action)
                : errorResponse(`Action not found: ${params.id}`, 404);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] PATCH /api/flow-actions/:id failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("DELETE", "/api/flows/:id", async (_req, params) => {
        try {
            await flowStore.deleteFlow(params.id);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] DELETE /api/flows/:id failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("DELETE", "/api/flow-actions/:id", async (_req, params) => {
        try {
            const inUse = await getActionInUseError(flowStore, scheduleStore, params.id);
            if (inUse) return errorResponse(inUse, 409);
            await flowStore.deleteAction(params.id);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] DELETE /api/flow-actions/:id failed:", err);
            return errorResponse(message, 500);
        }
    });

    // ── Run standalone action ───────────────────────────────────────

    apiRouter.register("POST", "/api/flow-actions/:id/run", async (req, params, ctx) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { taskId, projectId, prompt, label } = body;
        if (typeof taskId !== "string" && typeof projectId !== "string") {
            return errorResponse("Either taskId or projectId must be a string", 400);
        }
        if (prompt !== undefined && typeof prompt !== "string") {
            return errorResponse('Field "prompt" must be a string', 400);
        }
        if (label !== undefined && typeof label !== "string") {
            return errorResponse('Field "label" must be a string', 400);
        }

        try {
            const actions = await flowStore.getActions();
            const action = actions.find((a) => a.id === params.id);
            if (!action) {
                return errorResponse(`Action not found: ${params.id}`, 404);
            }

            // Resolve projectId when running in task context
            let resolvedProjectId = typeof projectId === "string" ? projectId : undefined;
            if (typeof taskId === "string" && !resolvedProjectId) {
                const task = await taskStore.getTask(taskId);
                if (!task) {
                    return errorResponse(`Task not found: ${taskId}`, 404);
                }
                resolvedProjectId = task.projectId;
            }

            // Validate agent type availability (shell sessions don't need agent checks)
            if (
                action.sessionType !== "shell" &&
                !availableAgentTypes(agents).has(action.sessionType)
            ) {
                return errorResponse(
                    `Agent type "${action.sessionType}" required by action is not available`,
                    400,
                );
            }

            const owner =
                typeof taskId === "string" ? { taskId } : { projectId: projectId as string };
            const sessionId = await sessionLifecycle.createSession({
                owner,
                notificationsFrom: starterSessionId(req, ctx),
                startedBySessionId: ctx?.principal === "sdk-agent" ? ctx.sessionId : undefined,
                type: action.sessionType,
                prompt: typeof prompt === "string" ? prompt : action.prompt,
                label: typeof label === "string" ? label : action.name,
                agentOptions: action.agentOptions,
                ...savedModeLaunch(action.sessionMode, action.sessionType),
            });

            return jsonResponse({ sessionId, actionId: action.id }, 201);
        } catch (err) {
            if (err instanceof ForbiddenError) return errorResponse(err.message, 403);
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flow-actions/:id/run failed:", err);
            return errorResponse(message, 500);
        }
    });

    // ── Flow execution ─────────────────────────────────────────────

    apiRouter.register("POST", "/api/flows/start", async (req) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { taskId, projectId, flowId, inputValues } = body;
        if (typeof flowId !== "string") {
            return errorResponse('Field "flowId" is required', 400);
        }
        if (typeof taskId !== "string" && typeof projectId !== "string") {
            return errorResponse("Either taskId or projectId must be a string", 400);
        }

        try {
            const flows = await flowStore.getFlows();
            const flow = flows.find((f) => f.id === flowId);
            if (!flow) return errorResponse(`Flow not found: ${flowId}`, 404);

            let validatedInputValues: Record<string, string> | undefined;
            if (inputValues !== undefined) {
                if (
                    typeof inputValues !== "object" ||
                    inputValues === null ||
                    Array.isArray(inputValues)
                ) {
                    return errorResponse(
                        "inputValues must be a plain object with string values",
                        400,
                    );
                }
                for (const [key, value] of Object.entries(inputValues as Record<string, unknown>)) {
                    if (typeof value !== "string") {
                        return errorResponse(`inputValues["${key}"] must be a string`, 400);
                    }
                }
                validatedInputValues = inputValues as Record<string, string>;
            }

            const owner =
                typeof taskId === "string" ? { taskId } : { projectId: projectId as string }; // safe: validated above
            const run = await flowRunner.startFlow(owner, flow, validatedInputValues);
            return jsonResponse(run, 201);
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows/start failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/flows/:ownerId/:flowId/stop", async (_req, params) => {
        try {
            await flowRunner.stopFlow(params.ownerId, params.flowId);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows/:ownerId/:flowId/stop failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/flows/:ownerId/:flowId/pause", async (_req, params) => {
        try {
            await flowRunner.pauseFlow(params.ownerId, params.flowId);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows/:ownerId/:flowId/pause failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/flows/:ownerId/:flowId/resume", async (_req, params) => {
        try {
            await flowRunner.resumeFlow(params.ownerId, params.flowId);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows/:ownerId/:flowId/resume failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/flows/:ownerId/:flowId/skip", async (_req, params) => {
        try {
            await flowRunner.skipAction(params.ownerId, params.flowId);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows/:ownerId/:flowId/skip failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("POST", "/api/flows/:ownerId/:flowId/jump", async (req, params) => {
        let body: Record<string, unknown>;
        try {
            body = (await req.json()) as Record<string, unknown>;
        } catch {
            return errorResponse("Invalid JSON body", 400);
        }

        const { actionIndex } = body;
        if (typeof actionIndex !== "number") {
            return errorResponse('Field "actionIndex" is required and must be a number', 400);
        }

        try {
            await flowRunner.jumpToAction(params.ownerId, params.flowId, actionIndex);
            return jsonResponse({ success: true });
        } catch (err) {
            const message = err instanceof Error ? err.message : "Unknown error";
            console.error("[api] POST /api/flows/:ownerId/:flowId/jump failed:", err);
            return errorResponse(message, 500);
        }
    });

    apiRouter.register("GET", "/api/flow-runs/:ownerId/:flowId", async (_req, params) => {
        const run = await flowStore.getFlowRun(params.ownerId, params.flowId);
        if (!run) return errorResponse("Flow run not found", 404);
        return jsonResponse(run);
    });

    apiRouter.register("GET", "/api/flow-runs/:ownerId", async (_req, params) => {
        const runs = await flowStore.getFlowRunsForOwner(params.ownerId);
        return jsonResponse({ runs });
    });
}

export { registerFlowRoutes };
export type { FlowRouteDeps };
