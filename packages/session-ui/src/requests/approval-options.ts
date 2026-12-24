import type { SdkApprovalDecision } from "@taskflow/shared";

export const DECISION_LABELS: Record<SdkApprovalDecision, string> = {
    allow_once: "Allow once",
    allow_session: "Allow for session",
    allow_always: "Always allow",
    deny: "Deny",
};

/** An approval's buttons, the main one last, and what goes into its menu. */
export function splitApprovalOptions(options: readonly SdkApprovalDecision[]): {
    primary: SdkApprovalDecision[];
    overflow: SdkApprovalDecision[];
} {
    const unique = [...new Set(options)];
    const allow = unique.filter((option) => option !== "deny");
    const mainAllow = allow.includes("allow_once") ? "allow_once" : allow[0];
    return {
        primary: [
            ...unique.filter((option) => option === "deny"),
            ...allow.filter((option) => option === mainAllow),
        ],
        overflow: allow.filter((option) => option !== mainAllow),
    };
}
