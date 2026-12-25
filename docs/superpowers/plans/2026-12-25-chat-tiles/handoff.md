# Handoff: chat background tiles (TSK-89)

- 2026-12-25: all three sections are done. Neon reviewed the plan (follow-ups folded in) and the finished code (clear, no findings).
- Commits: BearingKind `42e8bc04b` (the drawing), Taskflow `8fbdbf19` (desktop) and `0c902fce` (phone). Nothing is pushed.
- Seen in the real chat component from `file://` in Electron (Baby Sleep, Journal Light, Kanagawa), and in the real app in an iPhone and an iPad simulator: live chat, saved chat, a transparent HTML page, a theme change with the chat open, keyboard, rotation. A terminal and an empty pane stay plain. The tile doesn't move while messages scroll.
- Not seen: a packaged desktop app, a physical iPhone or iPad.
- Left for the owner: try it. The phone needs a new build, because the tile is a native view; an older build shows the plain background.
- To change the drawing: edit BearingKind's `web/bearingkind/src/drawings/workshop.ts`, run `bun run artwork` there, then `bun scripts/sync-chat-tile.ts` here.
