import { renderPromptTemplate } from "@taskflow/shared";
import type {
    AgentType,
    BuiltinActionVariableValues,
    HeadlessBuiltinActionId,
    Project,
} from "@taskflow/shared";
import type { BuiltinActions } from "./builtin-actions";
import type { SettingsStore } from "./settings-store";
import { headlessAgentEnv } from "./agent-accounts";
import { LEAVES_CONVERSATION, runHeadlessAgent } from "./headless-agent";

interface BuiltinRunContext {
    cwd?: string;
    /** The project the run belongs to, for its account override; null when none. */
    project: Project | null;
    /** What the agent should know besides the action's prompt, which the user can change. */
    preface?: string;
}

interface BuiltinActionRunner {
    runHeadless<K extends HeadlessBuiltinActionId>(
        id: K,
        vars: BuiltinActionVariableValues[K],
        context: BuiltinRunContext,
    ): Promise<string>;
}

interface BuiltinActionRunnerDeps {
    builtinActions: Pick<BuiltinActions, "get">;
    settingsStore: SettingsStore;
    /** A run starts that leaves a conversation in its folder. Returns what to call at its end. */
    onConversation?: (run: { type: AgentType; cwd: string }) => () => void;
}

function createBuiltinActionRunner({
    builtinActions,
    settingsStore,
    onConversation,
}: BuiltinActionRunnerDeps): BuiltinActionRunner {
    return {
        async runHeadless(id, vars, context) {
            try {
                const action = await builtinActions.get(id);
                // Saving validates that headless built-ins always name an agent.
                if (!action.sessionType) throw new Error(`Built-in action ${id} has no agent`);
                const env = headlessAgentEnv(
                    action.sessionType,
                    action.agentOptions,
                    await settingsStore.get(),
                    context.project,
                );
                const { cwd = process.cwd(), preface } = context;
                const prompt = renderPromptTemplate(action.prompt, vars);
                const type = action.sessionType;
                const end = LEAVES_CONVERSATION.has(type)
                    ? onConversation?.({ type, cwd })
                    : undefined;
                try {
                    return await runHeadlessAgent({
                        type,
                        options: action.agentOptions,
                        prompt: preface ? `${preface}\n\n${prompt}` : prompt,
                        cwd,
                        env,
                    });
                } finally {
                    end?.();
                }
            } catch (error) {
                // Callers fall back silently; leave a trace for "why is my title wrong".
                console.warn(
                    `Built-in action ${id} failed: ${error instanceof Error ? error.message : String(error)}`,
                );
                throw error;
            }
        },
    };
}

export { createBuiltinActionRunner };
export type { BuiltinActionRunner };
