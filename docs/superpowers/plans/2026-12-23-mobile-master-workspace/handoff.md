# Handoff

Built, tested and checked on simulators on 2026-12-23. On branch `task/tsk-58-task-work-item`, not merged or pushed.

**Checked by hand** (iPhone and iPad simulators, real Claude sessions, sandbox backends): start an agent in master, chat, answer its question, tap its alert, resume it after a backend restart, close it; iPad tabs, no Chats button, no master row in the archived projects; unpairing; the new app with a backend from `main` (loads, no master row).

**Not tried by hand:** a real iPhone or iPad, an approval prompt (questions were tried), an alert tapped while the archived projects list is open, a new session with an agent other than Claude, and an older app with the new backend.

**Next, for the owner:** merge, push, version bump, TestFlight. A phone needs both the new desktop version and the new app.

**Left alone:** see the end of the plan. Also, a prompt sent just as its task is being deleted can still reach the agent before it is stopped. `main` does the same, for the desktop too.
