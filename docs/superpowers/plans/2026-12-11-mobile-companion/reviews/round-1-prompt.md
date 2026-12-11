# Plan Review Request — Round 1 (TSK-11 Mobile companion and SDK sessions)

Please review the design spec and 10-section implementation plan for Taskflow's Mobile Companion and SDK sessions feature against the real codebase in this repository.

## Owner requirements (verbatim)

From TaskTray `TSK-11`:
> The app will have to support sessions via AgentSDK, ACP, codex server.
> They don’t even have to work in desktop UI. I would keep them somehow listed, but wouldn’t invest into displaying them properly yet. Just ability to close.
>
> They’d be used only by mobile companion. Started from it and communicated with.
>
> Currently I have to use T3 code when I need to work remotely with iphone only.
>
> As a next step we can rip off T3 code (open source) and extract session rendering from it.
> I would keep ability to use both cli and sdk way.
> There would be a setting which one is default and option in Shift+Click

Owner clarification in chat:
> Tailscale is enough for me.

## Documents to review

- Spec: `docs/superpowers/specs/2026-12-11-mobile-companion-design.md`
- Plan index: `docs/superpowers/plans/2026-12-11-mobile-companion.md`
- Handoff & chain: `docs/superpowers/plans/2026-12-11-mobile-companion/handoff.md`, `docs/superpowers/plans/2026-12-11-mobile-companion/chain.md`
- Sections:
  - `docs/superpowers/plans/2026-12-11-mobile-companion/01-sdk-session-core.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/02-driver-claude-sdk.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/03-driver-codex-server.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/04-driver-acp.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/05-desktop-tui-minimal-sdk.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/06-tailscale-mobile-auth.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/07-session-ui-package.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/08-mobile-companion-pwa.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/09-desktop-sdk-renderer.md`
  - `docs/superpowers/plans/2026-12-11-mobile-companion/10-cli-sdk-mode-setting-and-shift-click.md`

## What to audit against the real Taskflow codebase

1. **Codebase accuracy & cross-section contracts:** Verify cited file paths, exported symbols, store/router/handler shapes, `SessionRef` / `TaskStore` / `session-lifecycle.ts` / `ws/auth.ts` / `ws/server.ts` / `settings-store.ts` / `electron/src/backend-manager.ts` / `packages/ui` / `packages/tui` / `oxlint` / `bun build --compile` assumptions against the actual repository files.
2. **Security & auth boundaries:** Audit Tailscale HTTPS `Host`/`Origin` allowlisting, `/mobile/*` static serving, pairing code exchange, `HttpOnly` cookie CSRF rules on HTTP and WebSocket upgrades, `/cdp/*` isolation, and revocation.
3. **Session lifecycle & edge cases:** Audit SDK session creation, resume after restart, move between tasks/projects, close during active turn/pending approval, backend shutdown, `DataDirGate` / `DataDirMigrator`, multi-backend desktop UI (`packages/ui/src/stores/session-store.ts`, `session-sync.ts`, `backend-store.ts`), and TUI behavior.
4. **Driver feasibility & protocol bugs:** Audit Claude Agent SDK (`bun build --compile`, `pathToClaudeCodeExecutable`, `CLAUDE_CONFIG_DIR`, `canUseTool`), Codex app-server (`codex app-server` protocol & `CODEX_HOME`), and ACP (`opencode acp`, `kimi acp`, `agy acp` v1/v2 handshake, system prompt injection, resume replay, workspace guard).
5. **Packaging, build, and workspace integration:** Audit adding `packages/session-ui` and `packages/mobile` to Bun workspaces, Tailwind v4 `@source`, `oxlint`, `tsconfig`, `electron/package.json` `extraResources` (mac/win/linux!), and Stage 1 -> Stage 2 clean handoff.

## Output format

Group findings by severity: **Blockers**, **Majors**, **Minors**.
For every finding include:
- Concrete `file:line` references (both in the plan/spec and in the actual Taskflow codebase).
- Why it breaks or creates a real bug/gap.
- The exact fix to make in the spec and/or section file(s).
