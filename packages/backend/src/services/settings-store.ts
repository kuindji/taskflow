import { mkdir, readFile, rename } from "fs/promises";
import { dirname, isAbsolute, resolve } from "path";
import { acquireFileMutationLock } from "./file-mutation-lock";
import { KeyedQueue } from "./keyed-queue";
import { writeJsonAtomic } from "./write-file-atomic";
import {
    ALL_AGENT_TYPES,
    ANTIGRAVITY_EFFORT_LEVELS,
    ANTIGRAVITY_MODES,
    CLAUDE_EFFORT_LEVELS,
    CLAUDE_PERMISSION_MODES,
    CODEX_APPROVAL_POLICIES,
    CODEX_REASONING_EFFORTS,
    CODEX_SANDBOX_MODES,
    DEFAULT_AGENT_ACCOUNT_ID,
    DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    DEFAULT_CHAT_FONT_FAMILY,
    DEFAULT_CHAT_FONT_SIZE,
    DEFAULT_CHAT_HIDE_WORK_DETAILS,
    DEFAULT_EDITOR_FONT_FAMILY,
    DEFAULT_EDITOR_FONT_SIZE,
    DEFAULT_EDITOR_MARKDOWN_WIDTH,
    DEFAULT_EDITOR_WORD_WRAP,
    DEFAULT_GENERAL_FONT_FAMILY,
    DEFAULT_GENERAL_FONT_SIZE,
    DEFAULT_TAILSCALE_SERVE_PORT,
    DEFAULT_TERMINAL_FONT_FAMILY,
    DEFAULT_TERMINAL_FONT_SIZE,
    DEFAULT_TERMINAL_SHELL,
    DEFAULT_THEME_ID,
    INHERIT_AGENT_ACCOUNT,
    isAgentType,
    isSessionMode,
    normalizeAutoCompactTokens,
} from "@taskflow/shared";
import type {
    AccountAgentType,
    AgentAccount,
    AntigravitySettings,
    AppSettings,
    ChatSettings,
    ClaudeSettings,
    CodexSettings,
    EditorSettings,
    MobileAccessSettings,
    NetworkSettings,
    GeneralSettings,
    OpenCodeSettings,
    RemoteAgentSettings,
    SettingsUpdatePayload,
} from "@taskflow/shared";

const MIN_FONT_SIZE = 8;
const MAX_FONT_SIZE = 32;

function clampFontSize(value: unknown, fallback: number): number {
    if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
    return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
}

function normalizeFontSizes(settings: AppSettings, defaults: AppSettings): boolean {
    let changed = false;
    for (const key of ["general", "terminal", "editor", "chat"] as const) {
        const clamped = clampFontSize(settings[key].fontSize, defaults[key].fontSize);
        if (settings[key].fontSize !== clamped) {
            settings[key].fontSize = clamped;
            changed = true;
        }
    }
    return changed;
}

const DEFAULTS: AppSettings = {
    general: {
        fontFamily: DEFAULT_GENERAL_FONT_FAMILY,
        fontSize: DEFAULT_GENERAL_FONT_SIZE,
        defaultAgent: "claude",
        defaultSessionMode: "sdk",
        defaultRuntime: "bun",
        favoriteAgents: [...ALL_AGENT_TYPES],
        confirmBeforeExit: false,
    },
    terminal: {
        fontFamily: DEFAULT_TERMINAL_FONT_FAMILY,
        fontSize: DEFAULT_TERMINAL_FONT_SIZE,
        defaultShell: DEFAULT_TERMINAL_SHELL,
    },
    editor: {
        fontFamily: DEFAULT_EDITOR_FONT_FAMILY,
        fontSize: DEFAULT_EDITOR_FONT_SIZE,
        wordWrap: DEFAULT_EDITOR_WORD_WRAP,
        internalEditor: "monaco",
        externalEditor: "system",
        markdownWidth: DEFAULT_EDITOR_MARKDOWN_WIDTH,
    },
    chat: {
        fontFamily: DEFAULT_CHAT_FONT_FAMILY,
        fontSize: DEFAULT_CHAT_FONT_SIZE,
        hideWorkDetails: DEFAULT_CHAT_HIDE_WORK_DETAILS,
        followUpBehavior: DEFAULT_CHAT_FOLLOW_UP_BEHAVIOR,
    },
    layout: {
        window: { width: 1400, height: 900, isMaximized: false },
        panels: {
            sidebarWidth: 220,
            fileExplorerWidth: 220,
            taskInfoWidth: 220,
            flowPanelWidth: 220,
            compactSidebar: false,
            collapsedProjectIds: [],
            wikiRailOpen: true,
            wikiRailWidth: 220,
        },
    },
    claude: {
        defaultModel: "default",
        defaultEffort: "default",
        permissionMode: "default",
        accounts: [],
        defaultAccount: "default",
        useBuiltInSdk: false,
        neverAskInBypass: false,
    },
    codex: {
        defaultModel: "",
        defaultReasoningEffort: "default",
        sandbox: "workspace-write",
        approvalPolicy: "on-request",
        dangerouslyBypassApprovalsAndSandbox: false,
        accounts: [],
        defaultAccount: "default",
    },
    opencode: {
        defaultModel: "",
        autoApprove: false,
    },
    pi: {
        defaultModel: "",
        thinking: "off",
        tools: "read,bash,edit,write,grep,find,ls",
    },
    kimi: {
        defaultModel: "",
        permissionMode: "manual",
    },
    antigravity: {
        defaultModel: "",
        defaultEffort: "default",
        mode: "manual",
        sandbox: false,
        dangerouslySkipPermissions: false,
        remoteControl: false,
    },
    appearance: {
        theme: DEFAULT_THEME_ID,
    },
    remoteAgent: {
        autoStart: false,
        appName: "",
        headless: false,
        permissionMode: "default",
    },
    network: {
        discoverable: true,
        displayName: "",
    },
    mobileAccess: {
        enabled: false,
        tailscalePort: DEFAULT_TAILSCALE_SERVE_PORT,
    },
};

function createDefaultSettings(): AppSettings {
    return {
        general: { ...DEFAULTS.general },
        terminal: { ...DEFAULTS.terminal },
        editor: { ...DEFAULTS.editor },
        chat: { ...DEFAULTS.chat },
        layout: {
            window: { ...DEFAULTS.layout.window },
            panels: { ...DEFAULTS.layout.panels },
        },
        claude: { ...DEFAULTS.claude, accounts: [] },
        codex: { ...DEFAULTS.codex, accounts: [] },
        opencode: { ...DEFAULTS.opencode },
        pi: { ...DEFAULTS.pi },
        kimi: { ...DEFAULTS.kimi },
        antigravity: { ...DEFAULTS.antigravity },
        appearance: { ...DEFAULTS.appearance },
        remoteAgent: { ...DEFAULTS.remoteAgent },
        network: { ...DEFAULTS.network },
        mobileAccess: { ...DEFAULTS.mobileAccess },
    };
}

/** Apply partial update, deleting keys set to null so defaults fill in on next get(). */
function applyNullable<T extends object>(target: T, patch: { [K in keyof T]?: T[K] | null }): void {
    for (const key of Object.keys(patch) as Array<keyof T>) {
        if (patch[key] === null) {
            Reflect.deleteProperty(target, key);
        } else if (patch[key] !== undefined) {
            target[key] = patch[key];
        }
    }
}

function isAgentAccount(value: unknown): value is AgentAccount {
    if (typeof value !== "object" || value === null) return false;
    const record = value as Record<string, unknown>;
    return (
        typeof record.id === "string" &&
        typeof record.name === "string" &&
        typeof record.homeDir === "string"
    );
}

/** Shape repair only. An unknown defaultAccount is kept so launches fail loudly. */
function normalizeAccountSettings(settings: ClaudeSettings | CodexSettings): boolean {
    let changed = false;
    // Read through `unknown` so this narrows on the actual runtime shape (which may
    // not match the static AgentAccount[] type for settings loaded from disk),
    // instead of TypeScript treating the "not every element matches" branch as
    // unreachable given the declared type.
    const accounts: unknown = settings.accounts;
    if (!Array.isArray(accounts)) {
        settings.accounts = [];
        changed = true;
    } else if (!accounts.every(isAgentAccount)) {
        settings.accounts = accounts.filter(isAgentAccount);
        changed = true;
    }
    if (typeof settings.defaultAccount !== "string" || settings.defaultAccount === "") {
        settings.defaultAccount = DEFAULT_AGENT_ACCOUNT_ID;
        changed = true;
    }
    return changed;
}

/**
 * Validates accounts and canonicalises their home dirs. Two spellings of one
 * directory ("/homes/x" and "/homes/x/") must not survive as distinct values:
 * downstream code compares home dirs by string (the Codex launch lock key, the
 * saved `SessionRef.agentHomeDir`, and the inherited-home check when resuming).
 */
function validateAndNormalizeAccountSettings(
    settings: ClaudeSettings | CodexSettings,
    agent: string,
): void {
    const ids = new Set<string>();
    const names = new Set<string>();
    const reserved = [DEFAULT_AGENT_ACCOUNT_ID, INHERIT_AGENT_ACCOUNT];
    const normalized: AgentAccount[] = [];
    for (const account of settings.accounts) {
        if (!account.id || reserved.includes(account.id) || ids.has(account.id)) {
            throw new Error(
                `${agent} account id "${account.id}" is empty, reserved, or duplicated`,
            );
        }
        ids.add(account.id);
        const name = account.name.trim();
        const key = name.toLowerCase();
        if (!name || reserved.includes(key) || names.has(key)) {
            throw new Error(
                `${agent} account name "${account.name}" is empty, reserved, or duplicated`,
            );
        }
        names.add(key);
        if (!isAbsolute(account.homeDir)) {
            throw new Error(`${agent} account "${name}" home directory must be an absolute path`);
        }
        normalized.push({ ...account, homeDir: resolve(account.homeDir) });
    }
    settings.accounts = normalized;
    if (settings.defaultAccount !== DEFAULT_AGENT_ACCOUNT_ID && !ids.has(settings.defaultAccount)) {
        throw new Error(
            `${agent} default account must be the built-in account or an existing account; choose another default account before deleting it`,
        );
    }
}

function normalizeAutoCompact(
    agent: AccountAgentType,
    settings: ClaudeSettings | CodexSettings,
): boolean {
    if (!("autoCompactTokens" in settings)) return false;
    const tokens = normalizeAutoCompactTokens(agent, settings.autoCompactTokens);
    if (tokens === settings.autoCompactTokens && tokens !== undefined) return false;
    if (tokens === undefined) delete settings.autoCompactTokens;
    else settings.autoCompactTokens = tokens;
    return true;
}

function normalizeCodexSettings(settings: CodexSettings, defaults: CodexSettings): boolean {
    const legacy = settings as CodexSettings & { fullAuto?: unknown };
    let changed = false;

    if (typeof settings.defaultModel !== "string") {
        settings.defaultModel = defaults.defaultModel;
        changed = true;
    }
    if (
        settings.defaultReasoningEffort !== "default" &&
        !(CODEX_REASONING_EFFORTS as readonly unknown[]).includes(settings.defaultReasoningEffort)
    ) {
        settings.defaultReasoningEffort = defaults.defaultReasoningEffort;
        changed = true;
    }
    if (!(CODEX_SANDBOX_MODES as readonly unknown[]).includes(settings.sandbox)) {
        settings.sandbox = defaults.sandbox;
        changed = true;
    }
    if (!(CODEX_APPROVAL_POLICIES as readonly unknown[]).includes(settings.approvalPolicy)) {
        const legacyPolicy: unknown = settings.approvalPolicy;
        settings.approvalPolicy =
            legacyPolicy === "always" || legacyPolicy === "unless-allow-listed"
                ? "untrusted"
                : defaults.approvalPolicy;
        changed = true;
    }
    if (typeof settings.dangerouslyBypassApprovalsAndSandbox !== "boolean") {
        settings.dangerouslyBypassApprovalsAndSandbox =
            defaults.dangerouslyBypassApprovalsAndSandbox;
        changed = true;
    }
    if (legacy.fullAuto !== undefined) {
        if (legacy.fullAuto === true) {
            settings.sandbox = "workspace-write";
            settings.approvalPolicy = "on-request";
        }
        delete legacy.fullAuto;
        changed = true;
    }

    changed = normalizeAccountSettings(settings) || changed;
    changed = normalizeAutoCompact("codex", settings) || changed;

    return changed;
}

function normalizeClaudeSettings(settings: ClaudeSettings, defaults: ClaudeSettings): boolean {
    const legacy = settings as ClaudeSettings & { dangerouslySkipPermissions?: unknown };
    let changed = false;

    if (typeof settings.defaultModel !== "string") {
        settings.defaultModel = defaults.defaultModel;
        changed = true;
    }
    if (
        settings.defaultEffort !== "default" &&
        !(CLAUDE_EFFORT_LEVELS as readonly unknown[]).includes(settings.defaultEffort)
    ) {
        settings.defaultEffort = defaults.defaultEffort;
        changed = true;
    }

    if (typeof settings.useBuiltInSdk !== "boolean") {
        settings.useBuiltInSdk = defaults.useBuiltInSdk;
        changed = true;
    }
    if (typeof settings.neverAskInBypass !== "boolean") {
        settings.neverAskInBypass = defaults.neverAskInBypass;
        changed = true;
    }

    const permissionModeIsValid =
        settings.permissionMode === "default" ||
        (CLAUDE_PERMISSION_MODES as readonly unknown[]).includes(settings.permissionMode);
    if (
        legacy.dangerouslySkipPermissions === true &&
        (settings.permissionMode === "default" || !permissionModeIsValid)
    ) {
        settings.permissionMode = "bypassPermissions";
        changed = true;
    } else if (!permissionModeIsValid) {
        settings.permissionMode = defaults.permissionMode;
        changed = true;
    }
    if (legacy.dangerouslySkipPermissions !== undefined) {
        delete legacy.dangerouslySkipPermissions;
        changed = true;
    }

    changed = normalizeAccountSettings(settings) || changed;
    changed = normalizeAutoCompact("claude", settings) || changed;

    return changed;
}

function normalizeAntigravitySettings(
    settings: AntigravitySettings,
    defaults: AntigravitySettings,
): boolean {
    let changed = false;
    if (typeof settings.defaultModel !== "string") {
        settings.defaultModel = defaults.defaultModel;
        changed = true;
    }
    if (
        settings.defaultEffort !== "default" &&
        !(ANTIGRAVITY_EFFORT_LEVELS as readonly unknown[]).includes(settings.defaultEffort)
    ) {
        settings.defaultEffort = defaults.defaultEffort;
        changed = true;
    }
    if (!(ANTIGRAVITY_MODES as readonly unknown[]).includes(settings.mode)) {
        settings.mode = defaults.mode;
        changed = true;
    }
    if (typeof settings.sandbox !== "boolean") {
        settings.sandbox = defaults.sandbox;
        changed = true;
    }
    if (typeof settings.dangerouslySkipPermissions !== "boolean") {
        settings.dangerouslySkipPermissions = defaults.dangerouslySkipPermissions;
        changed = true;
    }
    if (typeof settings.remoteControl !== "boolean") {
        settings.remoteControl = defaults.remoteControl;
        changed = true;
    }
    return changed;
}

function normalizeRemoteAgentSettings(
    settings: RemoteAgentSettings,
    defaults: RemoteAgentSettings,
): boolean {
    let changed = false;
    if (typeof settings.autoStart !== "boolean") {
        settings.autoStart = defaults.autoStart;
        changed = true;
    }
    if (typeof settings.appName !== "string") {
        settings.appName = defaults.appName;
        changed = true;
    }
    if (typeof settings.headless !== "boolean") {
        settings.headless = defaults.headless;
        changed = true;
    }
    if (
        settings.permissionMode !== "default" &&
        !(CLAUDE_PERMISSION_MODES as readonly unknown[]).includes(settings.permissionMode)
    ) {
        settings.permissionMode = defaults.permissionMode;
        changed = true;
    }
    return changed;
}

/** The advertiser reads these on every announce, so a hand-edited value of the
 *  wrong type would throw there and take the backend down. */
function normalizeNetworkSettings(settings: NetworkSettings, defaults: NetworkSettings): boolean {
    let changed = false;
    if (typeof settings.discoverable !== "boolean") {
        settings.discoverable = defaults.discoverable;
        changed = true;
    }
    if (typeof settings.displayName !== "string") {
        settings.displayName = defaults.displayName;
        changed = true;
    }
    return changed;
}

function normalizeMobileAccessSettings(
    settings: MobileAccessSettings,
    defaults: MobileAccessSettings,
): boolean {
    let changed = false;
    if (typeof settings.enabled !== "boolean") {
        settings.enabled = defaults.enabled;
        changed = true;
    }
    if (
        typeof settings.tailscalePort !== "number" ||
        !Number.isInteger(settings.tailscalePort) ||
        settings.tailscalePort < 1 ||
        settings.tailscalePort > 65535
    ) {
        settings.tailscalePort = defaults.tailscalePort;
        changed = true;
    }
    return changed;
}

function normalizeChatSettings(settings: ChatSettings, defaults: ChatSettings): boolean {
    let changed = false;
    if (typeof settings.hideWorkDetails !== "boolean") {
        settings.hideWorkDetails = defaults.hideWorkDetails;
        changed = true;
    }
    if (settings.followUpBehavior !== "queue" && settings.followUpBehavior !== "steer") {
        settings.followUpBehavior = defaults.followUpBehavior;
        changed = true;
    }
    return changed;
}

/** What the workspace and the chat both started with before each had its own font. */
const RETIRED_FONT_FAMILY = '"CaskaydiaCove Nerd Font Mono", monospace';
const RETIRED_CHAT_FONT_SIZE = 14;

/**
 * Every save writes the defaults out, so a file can hold fonts nobody chose. A font picked in
 * Appearance is saved as a bare name, which never equals the retired value.
 */
function replaceRetiredFonts(settings: AppSettings, defaults: AppSettings): boolean {
    let changed = false;
    if (settings.general.fontFamily === RETIRED_FONT_FAMILY) {
        settings.general.fontFamily = defaults.general.fontFamily;
        changed = true;
    }
    if (settings.chat.fontFamily === RETIRED_FONT_FAMILY) {
        settings.chat.fontFamily = defaults.chat.fontFamily;
        if (settings.chat.fontSize === RETIRED_CHAT_FONT_SIZE) {
            settings.chat.fontSize = defaults.chat.fontSize;
        }
        changed = true;
    }
    return changed;
}

export class SettingsStore {
    private updateListeners = new Set<(settings: AppSettings) => void>();
    // update() is read-modify-write: overlapping calls (two clients, or the
    // UI and Electron's window-close PATCH) would each drop the other's patch.
    private readonly updates = new KeyedQueue();

    constructor(private filePath: string) {}

    /** Called after every `update()` with the re-read settings. Both the WS handler
     *  and `PATCH /api/settings` write through `update()`, so this sees both. */
    onUpdated(listener: (settings: AppSettings) => void): void {
        this.updateListeners.add(listener);
    }

    async get(): Promise<AppSettings> {
        const { settings, needsMigration } = await this.read(false);
        if (!needsMigration) return settings;
        // Persist the migration on the update queue and from a fresh read, so
        // an older snapshot can never land after (and erase) a saved update.
        return this.updates.run(this.filePath, async () => {
            await mkdir(dirname(this.filePath), { recursive: true });
            const releaseLock = await acquireFileMutationLock(this.filePath);
            try {
                const fresh = await this.read(true);
                if (fresh.needsMigration) {
                    try {
                        await writeJsonAtomic(this.filePath, fresh.settings);
                    } catch (error) {
                        console.error("Failed to persist settings migration:", error);
                    }
                }
                return fresh.settings;
            } catch (error) {
                console.error("Failed to read settings during migration:", error);
                return settings;
            } finally {
                await releaseLock();
            }
        });
    }

    /** Reads and normalizes the file; `needsMigration` says the file is stale. */
    private async read(
        strict: boolean,
    ): Promise<{ settings: AppSettings; needsMigration: boolean }> {
        let raw: string;
        try {
            raw = await readFile(this.filePath, "utf-8");
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") {
                return { settings: createDefaultSettings(), needsMigration: false };
            }
            if (strict) throw error;
            console.error("Failed to read settings file, using defaults:", error);
            return { settings: createDefaultSettings(), needsMigration: false };
        }

        let parsed: Partial<AppSettings> & {
            general?: Partial<GeneralSettings> & { externalEditor?: string };
        };
        try {
            parsed = JSON.parse(raw) as Partial<AppSettings> & {
                general?: Partial<GeneralSettings> & { externalEditor?: string };
            };
        } catch (error) {
            if (strict) {
                // Move a corrupt file aside so updates can succeed without silently losing it.
                const backupPath = `${this.filePath}.corrupt-${Date.now()}`;
                await rename(this.filePath, backupPath).catch(() => undefined);
                console.error(
                    `Corrupt settings file moved to ${backupPath}; falling back to defaults:`,
                    error,
                );
            } else {
                console.error("Failed to parse settings file, using defaults:", error);
            }
            return { settings: createDefaultSettings(), needsMigration: false };
        }

        try {
            const defaults = createDefaultSettings();

            // Migration: move externalEditor from general to editor
            let needsMigration = false;
            if (parsed.general && "externalEditor" in parsed.general) {
                const editorPartial: Partial<EditorSettings> = parsed.editor ?? {};
                if (!editorPartial.externalEditor) {
                    editorPartial.externalEditor = parsed.general.externalEditor;
                }
                parsed.editor = editorPartial as EditorSettings;
                delete parsed.general.externalEditor;
                needsMigration = true;
            }

            const result: AppSettings = {
                general: { ...defaults.general, ...parsed.general },
                terminal: { ...defaults.terminal, ...parsed.terminal },
                editor: { ...defaults.editor, ...parsed.editor },
                chat: { ...defaults.chat, ...parsed.chat },
                layout: {
                    window: { ...defaults.layout.window, ...parsed.layout?.window },
                    panels: { ...defaults.layout.panels, ...parsed.layout?.panels },
                },
                claude: { ...defaults.claude, ...parsed.claude },
                codex: { ...defaults.codex, ...parsed.codex },
                opencode: { ...defaults.opencode, ...parsed.opencode },
                pi: { ...defaults.pi, ...parsed.pi },
                kimi: { ...defaults.kimi, ...parsed.kimi },
                antigravity: { ...defaults.antigravity, ...parsed.antigravity },
                appearance: { ...defaults.appearance, ...parsed.appearance },
                remoteAgent: { ...defaults.remoteAgent, ...parsed.remoteAgent },
                network: { ...defaults.network, ...parsed.network },
                mobileAccess: { ...defaults.mobileAccess, ...parsed.mobileAccess },
            };

            // Tolerate agent values written by newer builds: drop unknown
            // entries instead of crashing downstream consumers that narrow on
            // the closed AgentType union. The on-disk file is left untouched
            // so the newer build keeps its authoritative values.
            if (!isAgentType(result.general.defaultAgent)) {
                result.general.defaultAgent = defaults.general.defaultAgent;
            }
            // Like defaultAgent: tolerate a newer build's value in memory only.
            if (!isSessionMode(result.general.defaultSessionMode)) {
                result.general.defaultSessionMode = defaults.general.defaultSessionMode;
            }
            if (Array.isArray(result.general.favoriteAgents)) {
                result.general.favoriteAgents = result.general.favoriteAgents.filter(isAgentType);
            }
            // Drop the retired OpenCode variant setting carried in from older files.
            const opencodeSettings: OpenCodeSettings & { defaultVariant?: string } =
                result.opencode;
            if (opencodeSettings.defaultVariant !== undefined) {
                delete opencodeSettings.defaultVariant;
                needsMigration = true;
            }
            needsMigration = replaceRetiredFonts(result, defaults) || needsMigration;
            needsMigration = normalizeFontSizes(result, defaults) || needsMigration;
            needsMigration = normalizeChatSettings(result.chat, defaults.chat) || needsMigration;
            needsMigration =
                normalizeClaudeSettings(result.claude, defaults.claude) || needsMigration;
            needsMigration = normalizeCodexSettings(result.codex, defaults.codex) || needsMigration;
            needsMigration =
                normalizeAntigravitySettings(result.antigravity, defaults.antigravity) ||
                needsMigration;
            needsMigration =
                normalizeRemoteAgentSettings(result.remoteAgent, defaults.remoteAgent) ||
                needsMigration;
            needsMigration =
                normalizeNetworkSettings(result.network, defaults.network) || needsMigration;
            needsMigration =
                normalizeMobileAccessSettings(result.mobileAccess, defaults.mobileAccess) ||
                needsMigration;

            return { settings: result, needsMigration };
        } catch (error) {
            if (strict) throw error;
            console.error("Failed to normalize settings file, using defaults:", error);
            return { settings: createDefaultSettings(), needsMigration: false };
        }
    }

    update(partial: SettingsUpdatePayload): Promise<AppSettings> {
        return this.updates.run(this.filePath, () => this.applyUpdate(partial));
    }

    private async applyUpdate(partial: SettingsUpdatePayload): Promise<AppSettings> {
        // Runs on the update queue, so it must not call get(): a migration
        // would queue behind this step and wait forever. The write below
        // persists any migration anyway.
        await mkdir(dirname(this.filePath), { recursive: true });
        const releaseLock = await acquireFileMutationLock(this.filePath);
        let settings: AppSettings;
        try {
            const { settings: current } = await this.read(true);
            if (partial.general) {
                applyNullable(current.general, partial.general);
                current.general.fontSize = clampFontSize(
                    current.general.fontSize,
                    DEFAULTS.general.fontSize,
                );
                if (!isSessionMode(current.general.defaultSessionMode)) {
                    current.general.defaultSessionMode = DEFAULTS.general.defaultSessionMode;
                }
            }
            if (partial.terminal) {
                applyNullable(current.terminal, partial.terminal);
                current.terminal.fontSize = clampFontSize(
                    current.terminal.fontSize,
                    DEFAULTS.terminal.fontSize,
                );
            }
            if (partial.editor) {
                applyNullable(current.editor, partial.editor);
                current.editor.fontSize = clampFontSize(
                    current.editor.fontSize,
                    DEFAULTS.editor.fontSize,
                );
            }
            if (partial.chat) {
                applyNullable(current.chat, partial.chat);
                current.chat.fontSize = clampFontSize(
                    current.chat.fontSize,
                    DEFAULTS.chat.fontSize,
                );
                normalizeChatSettings(current.chat, DEFAULTS.chat);
            }
            if (partial.layout?.window) {
                applyNullable(current.layout.window, partial.layout.window);
            }
            if (partial.layout?.panels) {
                applyNullable(current.layout.panels, partial.layout.panels);
            }
            if (partial.claude) {
                applyNullable(current.claude, partial.claude);
                normalizeClaudeSettings(current.claude, DEFAULTS.claude);
                validateAndNormalizeAccountSettings(current.claude, "Claude");
            }
            if (partial.codex) {
                applyNullable(current.codex, partial.codex);
                normalizeCodexSettings(current.codex, DEFAULTS.codex);
                validateAndNormalizeAccountSettings(current.codex, "Codex");
            }
            if (partial.opencode) {
                applyNullable(current.opencode, partial.opencode);
            }
            if (partial.pi) {
                applyNullable(current.pi, partial.pi);
            }
            if (partial.kimi) {
                applyNullable(current.kimi, partial.kimi);
            }
            if (partial.antigravity) {
                applyNullable(current.antigravity, partial.antigravity);
                normalizeAntigravitySettings(current.antigravity, DEFAULTS.antigravity);
            }
            if (partial.appearance) {
                applyNullable(current.appearance, partial.appearance);
            }
            if (partial.remoteAgent) {
                applyNullable(current.remoteAgent, partial.remoteAgent);
                normalizeRemoteAgentSettings(current.remoteAgent, DEFAULTS.remoteAgent);
            }
            if (partial.network) {
                applyNullable(current.network, partial.network);
            }
            if (partial.mobileAccess) {
                applyNullable(current.mobileAccess, partial.mobileAccess);
                normalizeMobileAccessSettings(current.mobileAccess, DEFAULTS.mobileAccess);
            }
            // Persist without null keys so defaults fill in on next get()
            await writeJsonAtomic(this.filePath, current);
            // Re-read to apply defaults for any deleted keys
            ({ settings } = await this.read(true));
        } finally {
            await releaseLock();
        }
        for (const listener of this.updateListeners) listener(settings);
        return settings;
    }
}
