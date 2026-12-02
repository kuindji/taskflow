The icon renderer adds substantial synchronous DOM work to ordinary edits in the search panel. Type checks and focused tests passed, but they do not cover this regression.

Review comment:

- [P2] Preserve unchanged SVG DOM when search results rerender — /Users/kuindji/Projects/taskflow/packages/ui/src/components/pen-icons/PenIcon.tsx:25-25
  Typing into Replace rerenders expanded search results even when the matches haven't changed. `PenIcon` memoizes the SVG string but passes a fresh `dangerouslySetInnerHTML` object, so React reparses the markup and replaces the SVG children on every keystroke. In a happy-dom reproduction with 500 matches, one edit rebuilt 1,009 SVG subtrees and reparsed about 8.6 MB of markup. Memoize the HTML object by icon name and instance ID so unchanged icons keep their DOM.
