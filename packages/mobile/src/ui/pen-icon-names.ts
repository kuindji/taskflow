import type { SessionRef } from "@taskflow/shared";

import type { MobilePenIconName } from "./pen-icons.generated";

const AGENT_PEN_ICONS: Record<SessionRef["type"], MobilePenIconName> = {
    claude: "agent-claude",
    codex: "agent-codex",
    opencode: "agent-opencode",
    pi: "agent-pi",
    kimi: "agent-kimi",
    antigravity: "agent-antigravity",
    shell: "terminal",
    editor: "notes",
};

/** Maps any Taskflow session type to its bundled mobile Pen icon name. */
export function agentPenIconName(type: SessionRef["type"]): MobilePenIconName {
    return AGENT_PEN_ICONS[type];
}
