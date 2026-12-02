The icon swap adds a measurable mount-time regression for broad searches. All 26 focused tests and the UI, Electron, and script typechecks passed.

Review comment:

- [P2] Defer Replace icon rendering in large search results — /Users/kuindji/Projects/taskflow/packages/ui/src/components/panels/SearchResults.tsx:89-89
  Search expands every matching file by default, so `MatchLine` mounts the full Pen Replace SVG for every match, even though the control is hidden until hover. In a 2,000-match Happy DOM fixture, the result list mounted 35.6 MB of SVG markup versus 0.71 MB at the base, and median mount time rose from 244 ms to 397 ms. The memoization in `PenIcon` helps rerenders but not this initial cost. Defer the artwork until the row is hovered or focused, while keeping the button keyboard-accessible.
