# Pen icons for Taskflow — design

TaskTray: `TSK-7` ("Pen icons for everything?"). Date: 2026-12-02.

## Intent

The owner likes the Pen icons, the hand-drawn set BearingKind's apps share
(Baby Sleep Tracker, Rookshade, Journal), and wants all of their software
under one style. Taskflow's desktop UI should look drawn by the same hand.

"Everything" means every icon Taskflow draws: the Lucide icons in the UI,
the six agent logos (the owner expects these to be the most fun), the app
icon and the menu bar icon.

## Goals

- Every Lucide icon in `packages/ui` becomes a Pen drawing; `lucide-react`
  leaves Taskflow's dependencies.
- The agent logos (Claude, Codex, OpenCode, Antigravity, Kimi, Pi) are
  redrawn in the Pen hand.
- The app icon (`electron/build/icon.*`) and the menu bar icon
  (`electron/build/menubar-icon.svg` → `dist/menubar-icon*.png`) are redrawn.
- Small icons stay legible: a lighter pen for icons drawn at 12–14 px.
- Every new drawing lives in BearingKind's shared Pen source so other apps
  can reuse it later (owner, 2026-12-02).

## Non-goals

- The TUI (`packages/tui`): it runs in a terminal and draws no SVG.
- Icons that third-party components draw themselves (Monaco's codicons,
  xterm). Taskflow does not own them.
- The file tree's Catppuccin file and folder icons
  (`packages/ui/public/icons/catppuccin/`, mapped in `src/lib/file-icons.ts`,
  drawn by `components/panels/FileIcon.tsx`). They stay: coloured
  per-type icons carry information a single-ink Pen icon can't (owner,
  2026-12-02).
- Redrawing the existing BST/Journal drawings. Where one fits, Taskflow
  uses it as is (re-inked with the light pen where small).

## Anti-goals

- A forked Pen hand. If Taskflow's drawings come out of a copy of the
  sketch code, the "one style" point is lost the first time either copy
  changes.
- Mush at 12 px. An icon that no longer reads at the size Taskflow draws it
  is worse than the Lucide icon it replaced.
- Taskflow's build depending on BearingKind. Building or releasing Taskflow
  must not need a BearingKind checkout.

## Constraints

- **The Pen source.** `~/Projects/BearingKind/main/assets/baby-sleep-tracker/icons/source/`:
  `geom.ts` (shapes in a 24-unit box), `art.ts` (every drawing, grouped:
  `GROUPS` top level, `ROOKSHADE_GROUPS`, `JOURNAL_GROUPS`, and `CANDIDATES`
  for variants awaiting a pick), `render.ts` (the pen: `Pen`, `ICON_PEN`,
  `iconBody(art, id, pen)`, `iconFile`), `export.ts` (writes
  `icons/<folder>/<id>.svg`, `--check` mode), `preview.ts` (writes the
  ignored `preview.html` with the candidates page). Its README is the
  reference for the drawing rules. Never edit exported SVGs by hand.
- **BearingKind's checkout rule.** Work directly on `main` in the `main/`
  clone and push to `origin/main`; no worktree, no branch. Other agents use
  that clone; pull before starting and keep commits scoped to the icon files.
- **`packages/pen-icons`** (BearingKind) generates one module per drawing
  from the folders listed in `scripts/options.ts`; its test fails while the
  modules are stale (`bun run generate`).
- **Ids in SVGs.** `iconBody` prefixes clip and mask ids with `bst-<id>-`.
  Two renders of the same id with different pens would carry the same ids
  with different geometry.
- **Sizes in Taskflow.** About 100 icon sites draw at 12–14 px (`h-3 w-3`,
  `h-3.5 w-3.5`, `size-3`, `size-3.5`), about 90 at 16 px (`h-4 w-4`,
  `size-4`), a handful at 20–32 px. The Pen set is drawn for 16–32 pt.
- **Taskflow's code rules** (`CLAUDE.md`): bun only, no `as any`, reusable
  types, no unused exports, no disabled oxlint rules; `bun fmt` scoped to
  the touched paths.
- **Agent logos today** (`packages/ui/src/components/icons/*Icon.tsx`) are
  single-colour `currentColor` SVGs except Kimi's blue accent.

## Approaches

Considered, with the owner's pick:

- **A. Draw in BearingKind's shared Pen source; copy the output into
  Taskflow.** — **Picked (owner, 2026-12-02).** New drawings and logos join
  `art.ts`; `export.ts` writes them, plus light-pen renders of every icon
  Taskflow uses. A sync script in Taskflow turns those SVGs into committed
  React components. One hand and one pen; reused drawings re-ink with the
  light pen from their real geometry; the candidates page and `--check`
  carry over. Cost: changing an icon is two steps (export in BearingKind,
  sync in Taskflow), and the work touches a clone other agents push to.
- **B. Copy the sketch code into Taskflow.** Self-contained, but forks the
  hand; every later pen tweak is made twice and the copies drift. Rejected:
  works against the reason for the change.
- **C. Depend on `@mobile-apps/pen-icons`.** Rejected: built for
  react-native-svg, unpublished, and would tie Taskflow's build to
  BearingKind's workspace.

## Design

### Drawings (BearingKind)

- **Reuse first.** Where an existing drawing fits, Taskflow uses it:
  `check` (Check, CheckIcon), `close` (X, XIcon), `chevron` turned
  (ChevronDown/Right/Up and their `*Icon` aliases), `arrow` turned
  (ArrowLeft, ArrowRight), `plus`, `minus`, `edit` (Pencil), `more`
  (Ellipsis, MoreHorizontal), `settings` (Settings2), `restart` (RotateCw),
  `undo` (Undo2), `info`, `help` (CircleHelp), `warning` (AlertTriangle),
  `date-time` (CalendarClock), `notes` (NotebookText), `journal/play`,
  `journal/pause`, `journal/delete` (Trash2). The builder confirms each fit
  on the preview page; a poor fit becomes a new drawing.
- **New drawings** for the rest, about 45: Archive, ArchiveRestore,
  ArrowDownToLine, ArrowUpFromLine, Bell, BookText, CaseSensitive,
  CircleIcon (radio dot), Columns2, Copy, Diff, Download, ExternalLink, Eye,
  FileCode, FilePlus, FileText, Filter, FolderOpen, FolderPlus, FolderTree,
  GitBranch, GitCommitHorizontal, GitFork, GitPullRequestCreateArrow, Globe,
  History, Loader2 (spinner), Maximize2, Monitor, Palette, PanelRight, Pin,
  Regex, Repeat, Replace, ReplaceAll, RotateCcw, Search, Server, ServerOff,
  SkipForward, Square (stop), SquareTerminal / Terminal (one drawing if
  their uses allow), WholeWord, WifiOff, Workflow, Zap (offer BST's bolt
  `event` first; my call). The final list comes from a fresh sweep of
  `lucide-react` imports at build time, plus the Lucide pencil pasted inline
  in `MarkdownInputHelper.tsx` (swapped like the imports; my call).
- **Filled states** (my call). Pen ink sits in `<g fill="none">`, so
  `fill-current` does nothing. The pinned `Pin` (`TaskCard.tsx`,
  `TaskHeader.tsx`) gets a `pin-on`/`pin-off` pair, as BST's
  `star-on`/`star-off`; the radio `CircleIcon` in `dropdown-menu.tsx` gets
  a drawn filled dot.
- **Agent logos:** one drawing each for Claude, Codex, OpenCode,
  Antigravity, Kimi, Pi. Single colour, `currentColor`, like every other
  Pen icon (Kimi's blue goes). Recognisable as the agent's mark, drawn in
  the Pen hand.
- **Where they live.** A `TASKFLOW_GROUPS` list in `art.ts`, exported into
  `icons/taskflow/<id>.svg`, as Journal's sit in `journal/`. Ids are
  generic (`search`, `git-branch`), not Taskflow-specific, so other apps can
  take them; logos are `agent-<name>`. `packages/pen-icons/scripts/options.ts`
  gains the `taskflow/` folder so the mobile apps can import them too. The
  icons README gains a Taskflow table (file, where Taskflow shows it,
  replaces), like Journal's.

### The light pen

- A second `Pen` in `render.ts` (`LIGHT_PEN`) for 12–14 px: thinner outline
  and line, no or fainter second pass, wider or no hatching. Its values are
  picked by the owner from variants on the preview page.
- `export.ts` writes light renders of every id Taskflow uses (whatever
  group it comes from) into `icons/light/<id>.svg`. The folder is generic:
  any desktop app drawing small icons can use it.
- Light renders get their own id prefix (`bst-<id>-light-`) so a light and a
  regular render of one icon can share a document.
- `export.ts --check` covers both folders.

### Picking (owner gate)

Same flow as Journal: candidates go into `CANDIDATES`, `preview.ts` shows
them, the owner picks one per row, picks move to `TASKFLOW_GROUPS` under
their final ids. For Taskflow the candidates page shows each drawing:

- at 12, 14, 16 and 20 px, light pen at 12–14 and regular from 16;
- in Taskflow's colours (`packages/ui/src/styles/global.css`, dark
  `--background: #1e1e2e` and its foreground/muted colours, plus a light
  canvas if Taskflow has one), not BST's;
- beside the Lucide icon it replaces, so the owner can judge the swap;
- with two or three light-pen variants side by side at 12 px, for the owner
  to pick the pen itself.

Two picking rounds: UI icons and logos together, then the app and menu bar
icons (different pen and pipeline).

### Taskflow side

- **Sync script** (e.g. `scripts/sync-pen-icons.ts`, run with bun). Reads
  `icons/taskflow/`, the top-level and `journal/` SVGs Taskflow uses, and
  `icons/light/`, from a BearingKind path given by argument or env var
  (default `~/Projects/BearingKind/main`). Writes one generated component
  module per icon into `packages/ui` (folder is the builder's call), plus a
  manifest of which BearingKind ids Taskflow takes. Generated files are
  committed; Taskflow builds never read BearingKind. A `--check` mode
  reports drift.
- **Component contract.** Each icon is a React component taking
  `className` (sizing stays in Tailwind classes, as with Lucide), an
  optional `weight: "light" | "regular"`, an optional turn for drawings
  used rotated (`chevron`, `arrow`), and the usual SVG/ARIA props the call
  sites pass today. It inlines the SVG with `currentColor` ink.
- **Unique ids per instance.** The same icon appears many times in one
  document; inlined SVGs with repeated clip and mask ids break (Chromium
  resolves `url(#id)` to the first match, and a match inside a hidden
  element stops clipping). The component rewrites its ids with React's
  `useId()`.
- **Weight per call site.** Sites drawn at 12–14 px use `light`; 16 px and
  up use `regular`. Which one is the default is the builder's call.
- **Swap.** Every `lucide-react` import is replaced; the shadcn primitives
  in `components/ui/` included. `lucide-react` is removed from
  `packages/ui/package.json`. The spinner keeps `animate-spin` (or its own
  motion if its drawing needs it).
- **Logos.** The `*Icon.tsx` components under `components/icons/` keep
  their names and props and render the Pen logos.

### App icon and menu bar icon

- The app icon follows BST's `app-icon.ts` pattern: a drawn mark with a
  finer pen (BST uses `SPLASH_PEN`), colours baked, written as SVG and
  rasterized into the formats `electron/build/` holds today (`icon.svg`,
  `icon.png`, `icon.icns`, `icon.ico`).
- The menu bar icon is a macOS template image (black ink on transparency,
  `menubar-icon.png` and `@2x`), built from an SVG the way
  `electron/build.ts` builds it today.
- The drawing code for both lives in BearingKind beside `app-icon.ts`
  (e.g. `taskflow-app-icon.ts`); the rasterized outputs are copied into
  Taskflow's `electron/build/`.

## Suggested stages

One Taskflow session each, chained:

1. BearingKind: light pen variants, Taskflow section of the preview page,
   candidates for the new UI icons and logos. Ends at the owner's picks.
2. BearingKind: picks into `TASKFLOW_GROUPS`, `LIGHT_PEN` fixed, export of
   `taskflow/` and `light/`, `packages/pen-icons` folder, README. Push.
3. Taskflow: sync script, generated components, every Lucide site swapped,
   logos swapped, `lucide-react` removed.
4. App icon and menu bar icon: candidates, owner pick, drawing code in
   BearingKind, outputs into Taskflow.

## Left to the builder

- Exact light-pen values (offered as variants, owner picks).
- Folder and file names of the generated components in `packages/ui`;
  whether `light` or `regular` is the default weight.
- Whether Terminal and SquareTerminal share a drawing, and similar merges
  where the uses allow.
- How each Lucide size class maps to a weight at sites that set size some
  other way.

## Amendments

Plan review round 1 (2026-12-02), checked against the code:

- **Light pen weight.** `Pen` gains `lineScale` (scales explicit line widths,
  which most drawings set) and the light pens can drop the second pass and
  hatching; the regular pen's output is unchanged.
- **Taskflow components.** One `PenIcon` component over one generated
  sources module, not one generated component per icon. The logo components
  keep their names; their props narrow to `className` and `weight`.
- **Weight per call site** follows the size the icon actually draws at,
  parent CSS included (shadcn buttons, menus and badges size their svgs).
- **`BookText`** reuses `journal/journal` (offered on the candidates page as
  "keep or redraw"), so it leaves the new-drawings list.
- **Candidates page colours.** All 14 bundled Taskflow themes are dark, so
  the page shows the default dark theme and `gruvbox-dark`; no light canvas.
  Previews open over loopback (Taskflow's browser refuses `file://`).
- **App icon rasters** are rendered by `electron/scripts/sync-app-icons.ts`
  (where `sharp` resolves), separate from the UI sync. The menu bar preview
  shows the tray's working and attention dots.

Plan review round 2 (2026-12-02):

- **Component contract.** `weight` is required on `PenIcon` and on the logo
  components; `PenIcon` takes `name`, `weight`, `turn?`, `className?` and
  `aria-label?` only (supersedes "optional weight" and "the usual SVG/ARIA
  props" above).
- **10 px sites.** Every `icon-2xs` button (flow transport, search toolbar
  and results, notification actions, task header copy buttons) draws its
  icon at 10 px; the owner's 8–10 px decision covers all of them.
- **Lucide baseline.** The candidates page reads a committed baseline
  fixture (Lucide drawings and today's logos) captured once from Taskflow,
  so it still regenerates after Taskflow drops `lucide-react`.
- **Menu bar rasterizers.** The new menu bar SVG must render correctly
  through all three `build.ts` paths (rsvg-convert, sips, sharp).

Plan review round 3 (2026-12-02):

- **Shared loading spinner.** `Button`'s spinner takes its weight from the
  button's size variant (`light` for `xs`, `icon-xs`, `icon-2xs`, else
  `regular`), since those variants resize it to 12 or 10 px.
- **Tests don't name reused Pen ids.** Any reused drawing may be replaced at
  the owner gate, so export and `PenIcon` tests pick their icon by what it
  contains (line-only, masked), not by id.

Regular pen only (owner, 2026-12-02, Section 1 gate; supersedes "The light
pen", the light-pen bullets of "Picking", "Weight per call site", and
`weight` in the component contract and the round 3 spinner amendment):

- **No light pen.** The owner compared three light pens with the regular
  pen at 8–14 px and kept the regular pen (`ICON_PEN`) for every icon at
  every size. There is no `LIGHT_PEN`, no `icons/light/` export and no list
  of light ids. Section 1's `Pen.name`, `lineScale` and skip guards stay in
  `render.ts`, tested and unused by exports.
- **No weight in Taskflow.** The sources module holds one markup per icon;
  `PenIcon` and the logo components take no `weight`; `Button`'s spinner
  has no per-size logic.
- **Sizes unchanged.** The 8–10 px sites keep their current classes.
- **Ids.** Every reused drawing and id stays as is; Lucide `Zap` uses BST's
  top-level `event`, so there is no `taskflow/zap`.
