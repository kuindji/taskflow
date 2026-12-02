# Section 4: App icon and menu bar icon (both repos)

Read first: BearingKind `S/app-icon.ts`, `S/mark.ts` (`SPLASH_PEN`), `S/splash.ts`; Taskflow `electron/build.ts:31-66` (menu bar PNGs from `build/menubar-icon.svg`: rsvg-convert, else sips on macOS, else sharp), `electron/src/tray-manager.ts:50-90` (working/attention dot, r = 3, painted at (32, 26) on the 36 px bitmap; ink inverted in dark mode), `electron/package.json` `build` config (only `linux` names an icon, `build/icon.png`; mac and win take electron-builder's defaults from `build/`), the current `electron/build/icon.svg` (a check mark with speed lines on a dark rounded square) and `menubar-icon.svg` (the same check and lines, black, 36-unit box). The icons came in with `d4859b39` with no recipe, so the conversion method is this section's to define.

Ends at an owner gate after Task 1.

### Task 1: Candidates

**Files (BearingKind):**
- Create: `S/taskflow-app-icon.ts` (draws, and with `--preview` writes `S/taskflow-app-icon-preview.html`)
- Modify: BearingKind `.gitignore` (ignore `taskflow-app-icon-preview.html` beside the existing `preview.html` rule), `S/tsconfig.json` `files` (add `taskflow-app-icon.ts`)

- [ ] **Step 1:** Draw 2–3 app icon candidates with `SPLASH_PEN` (or a finer pen of the same family) in the 120-unit square, keeping Taskflow's motif (check mark + speed lines) unless a variant explores another, colours baked (dark rounded square, light ink). For each, a menu bar version: same mark, black on transparency, legible at 18 px (1x) and 36 px (2x), no hatching finer than 1 px at 1x.
- [ ] **Step 2:** The preview shows each app icon at 1024, 256, 128, 32, 16 px on the macOS dock-like light and dark background, and each menu bar mark at 18 and 36 px on a light and a dark menu bar strip (dark = ink inverted, as `tray-manager.ts` does), in all three tray states: idle, working (blue `#3b82f6` dot) and attention (`#ffb703` dot), the dot drawn where `tray-manager.ts` paints it, beside today's icons. A candidate whose ink sits under the dot is redrawn before the gate.
- [ ] **Step 3:** `bun run typecheck:assets`. **Commit** `feat(pen-icons): Taskflow app and menu bar icon candidates`; push. Open the page in a Taskflow browser tab over loopback (plan index, Global Constraints), record the decision needed in `handoff.md`, stop the chain, notify.

### Task 2: Outputs into Taskflow

**Files (BearingKind):** `S/taskflow-app-icon.ts` writes `assets/taskflow/app-icon.svg` and `assets/taskflow/menubar-icon.svg` (picked variant only; colours baked; menu bar ink `black`), creating `assets/taskflow/` if missing.
**Files (Taskflow):** `electron/build/icon.svg`, `icon.png` (1024), `icon.icns`, `icon.ico`, `menubar-icon.svg`; new `electron/scripts/sync-app-icons.ts` (`bun electron/scripts/sync-app-icons.ts [--from <bearingkind-main>]`, same `--from` default as the UI sync) copying the two SVGs and rendering the rasters. It lives under `electron/` because `sharp` is an `electron` dependency and does not resolve from the root `scripts/` folder; `scripts/sync-pen-icons.ts` stays UI-only.

- [ ] **Step 1:** BearingKind: keep the picked variant, write the two SVGs, commit `feat(pen-icons): Taskflow app and menu bar icons (owner pick)`, push.
- [ ] **Step 2:** Taskflow: `sync-app-icons.ts` renders `icon.png` 1024 with sharp, `icon.icns` with `iconutil` from a sharp-rendered `.iconset` (16…1024 incl. @2x), `icon.ico` (16, 24, 32, 48, 64, 128, 256 PNG frames; use the method the history shows, else write the ICO container directly from sharp PNG buffers). macOS-only steps fail with a clear message elsewhere. After writing, it checks its outputs: `icon.png` decodes as 1024 × 1024 with an alpha channel (sharp `metadata()`), and the ICO header lists exactly the seven frame sizes, each frame decoding as a PNG of that size.
- [ ] **Step 3:** `cd electron && bun build.ts` (or the build step that runs `buildMenuBarIconPng`), check `dist/menubar-icon.png` / `@2x` are 18 and 36 px with alpha and look right (screenshot them). Exercise all three rasterizers of `buildMenuBarIconPng` on the new SVG, each by hand with `build.ts`'s arguments at 18 and 36 px: rsvg-convert, `sips` (macOS without rsvg-convert; works on today's SVG outside a sandbox, checked 2026-12-02, but fails inside Codex's read-only sandbox, so run it yourself) and sharp (`bun -e` from `electron/`: Windows and Linux without rsvg-convert). Every output must be correct and legible; if a branch mishandles the art (e.g. clip paths), simplify the SVG or fix that branch before committing, and screenshot the three side by side. Run `bun run package` (from the Taskflow root) only if the owner asks; otherwise inspect `icon.icns` with an `iconutil -c iconset` round-trip.
- [ ] **Step 4:** Commit `feat(electron): Pen app and menu bar icons`. Record in `handoff.md` that the dock icon cache may need `killall Dock` to show the new icon after install.
