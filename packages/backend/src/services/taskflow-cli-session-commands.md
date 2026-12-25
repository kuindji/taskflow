## Session commands
`taskflow-cli session list` List the agents running now, of every provider: ID, name, project, task, state, and whether they can receive messages.
`taskflow-cli session messages <sessionId> [--limit N] [--before <messageId>]` Read a chat's latest messages, without its tool calls. For older ones, pass `olderBefore` from the last result as `--before`.
`taskflow-cli session send <sessionId> "<message>"` Send a message to another agent's chat. It is not typed into a terminal: agents in a terminal can send messages, but can't receive messages or replies. The result says whether it was delivered, not whether the agent agrees. Exits non-zero with the reason when it wasn't.
`taskflow-cli session rename <sessionId> "New Label"` Rename a session tab.
`taskflow-cli session snapshot <sessionId>` Get terminal snapshot of a session.
`taskflow-cli session tail <sessionId>` Get last 100 lines of session output.
`taskflow-cli session tail <sessionId> --lines 50` Get last N lines of session output.
`taskflow-cli session status <sessionId>` Get session status (working, attention, idle).
`taskflow-cli session close` Close/terminate your own process (usually, when you have finished your work).
`taskflow-cli session close <sessionId>` Close/terminate another session.
`taskflow-cli session move --task <taskId>` Move your own session to another task (e.g. one you just created). The process and its working directory stay the same.
`taskflow-cli session move --project <projectId>` Move your own session to a project's level.
`taskflow-cli session move --master` Move your own session to the Master Workspace.
`taskflow-cli session move --task <taskId> --session <sessionId>` Move another session. Only agent sessions can be moved; flow sessions and the remote agent cannot.
After a move, taskflow-cli commands run from inside the session act on its new owner.
`taskflow-cli session input <sessionId> "<message>"` Write to a terminal session's stdin; for chats, use `session send` (appends \r by default, simulating Enter).
`taskflow-cli session input <sessionId> "<message>" --raw` Write without appending \r (for control sequences or partial input).