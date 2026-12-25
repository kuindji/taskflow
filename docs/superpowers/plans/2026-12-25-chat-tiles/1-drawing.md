# Section 1: The drawing

### Task 1: Taskflow's tile in BearingKind

Repository: `~/Projects/BearingKind/main`, paths below are under `web/bearingkind/`, except `assets/`, which is at the repository root.

**Files:**
- Create: `src/drawings/workshop.ts`, `src/drawings/workshop.test.ts`, `src/drawings/fixtures/wall-taskflow.svg`
- Modify: `src/drawings/patterns.ts`, `src/drawings/patterns.test.ts`, `scripts/artwork.ts`, `scripts/artwork.test.ts`, `assets/README.md`
- Generated: `assets/taskflow/background/{tile.svg,tile.png,tile@2x.png,tile@3x.png}`

**Interfaces:**
- Produces: `WORKSHOP_SPEC: ScatterSpec`, `WORKSHOP_DISPLAY_POINTS = 384`; tile id `"taskflow"`; the file `assets/taskflow/background/tile.svg`.

- [ ] Copy the previewed tile, `previews/out/workshop.svg`, to `fixtures/wall-taskflow.svg`. It is the approved picture.
- [ ] Tests first: add `"taskflow"` to `SCATTERED` and `FIXTURES` in `patterns.test.ts` (which compares pixels), with a 384 display size. It has a tile and no scene, so `IDS` becomes `[...SCENE_IDS, "taskflow"]`. In `workshop.test.ts` pin 97 drawings and 85 fillers. In `artwork.test.ts` add the three PNG sizes (640, 1280, 1920) and the four new paths in the sorted list, and a check that Taskflow, like Journal, exports only its tile. Run them; they fail on the unknown id.
- [ ] Move the `workshop` spec and its motifs from `previews/tiles.ts` into `workshop.ts`, with the same geometry, order, turns, bands, pen 0.78, gap 4 and seed 89. Reuse exported motifs; don't edit `motifs.ts` or `desk.ts`.
- [ ] Register it in `TILES` and `DISPLAY_SIZES`: `DrawnAppId` gains `"taskflow"`, `SceneAppId` becomes `Exclude<DrawnAppId, "taskflow">`, and `TILE_ONLY_APPS` gains `"taskflow"`. The website doesn't show it.
- [ ] `bun run artwork`, then `bun run artwork:check`. Only `assets/taskflow/background/` may change. Add Taskflow to the README's list of tiles.
- [ ] `bun run typecheck` and `bun run lint` at the repository root, then commit: `feat(assets): Taskflow's background tile`.

### Task 2: The copy in Taskflow

**Files:**
- Create: `scripts/sync-chat-tile.ts`
- Generated: `packages/ui/src/assets/chat-tile.webp` (768 px), `packages/mobile/modules/taskflow-tile-background/ios/images/taskflow-chat-tile@2x.png` (768 px) and `@3x.png` (1152 px)

- [ ] Write the script after `scripts/sync-tab-icons.ts`: same `BEARINGKIND_ROOT` argument, `rsvg-convert` for the PNGs, `cwebp` (or `magick`) for the WebP. It creates its output folders. A missing tool or source is an error that names it.
- [ ] Run it. The WebP is under 60 KB, and all three have a transparent background.
- [ ] Commit the script and the desktop file with section 2, and the PNGs with section 3.
