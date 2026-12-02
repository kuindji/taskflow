# Section 4: App icon and menu bar icon (both repos)

Read first: BearingKind `S/app-icon.ts`, `S/mark.ts` (`SPLASH_PEN`), `S/splash.ts`; Taskflow `electron/build.ts:31-66` (menu bar PNGs from `build/menubar-icon.svg`), `electron/package.json` `build` config (icon fields), the current `electron/build/icon.svg` (a check mark with speed lines on a dark rounded square) and `menubar-icon.svg` (the same check and lines, black, 36-unit box). `git log --follow electron/build/icon.icns electron/build/icon.ico` for how they were made.

Ends at an owner gate after Task 1.

### Task 1: Candidates

**Files (BearingKind):**
- Create: `S/taskflow-app-icon.ts` (draws, and with `--preview` writes ignored `S/taskflow-app-icon-preview.html`)

- [ ] **Step 1:** Draw 2–3 app icon candidates with `SPLASH_PEN` (or a finer pen of the same family) in the 120-unit square, keeping Taskflow's motif (check mark + speed lines) unless a variant explores another, colours baked (dark rounded square, light ink). For each, a menu bar version: same mark, black on transparency, legible at 18 px (1x) and 36 px (2x), no hatching finer than 1 px at 1x.
- [ ] **Step 2:** The preview shows each app icon at 1024, 256, 128, 32, 16 px on the macOS dock-like light and dark background, and each menu bar mark at 18 and 36 px on a light and a dark menu bar strip, beside today's icons.
- [ ] **Step 3:** `bun run typecheck:assets` (add the file to `S/tsconfig.json` only if it should be checked; `app-icon.ts` is not). **Commit** `feat(pen-icons): Taskflow app and menu bar icon candidates`; push. Open the page in a Taskflow browser tab, record the decision needed in `handoff.md`, stop the chain, notify.

### Task 2: Outputs into Taskflow

**Files (BearingKind):** `S/taskflow-app-icon.ts` writes `assets/taskflow/app-icon.svg` and `assets/taskflow/menubar-icon.svg` (picked variant only; colours baked; menu bar ink `black`).
**Files (Taskflow):** `electron/build/icon.svg`, `icon.png` (1024), `icon.icns`, `icon.ico`, `menubar-icon.svg`; `scripts/sync-pen-icons.ts` gains `--app-icons` copying the two SVGs and rendering the rasters.

- [ ] **Step 1:** BearingKind: keep the picked variant, write the two SVGs, commit `feat(pen-icons): Taskflow app and menu bar icons (owner pick)`, push.
- [ ] **Step 2:** Taskflow: `--app-icons` renders `icon.png` 1024 with sharp, `icon.icns` with `iconutil` from a sharp-rendered `.iconset` (16…1024 incl. @2x), `icon.ico` (16, 24, 32, 48, 64, 128, 256 PNG frames; use the method the history shows, else write the ICO container directly from sharp PNG buffers). macOS-only steps fail with a clear message elsewhere.
- [ ] **Step 3:** `cd electron && bun build.ts` (or the build step that runs `buildMenuBarIconPng`), check `dist/menubar-icon.png` / `@2x` render (rsvg-convert handles clip paths; verify sips fallback output too if rsvg-convert is absent). Run `bun run package` only if the owner asks; otherwise inspect `icon.icns` with `iconutil -c iconset` round-trip.
- [ ] **Step 4:** Commit `feat(electron): Pen app and menu bar icons`. Record in `handoff.md` that the dock icon cache may need `killall Dock` to show the new icon after install.
