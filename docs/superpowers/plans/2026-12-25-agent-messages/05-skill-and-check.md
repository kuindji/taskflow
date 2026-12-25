# 5. Skill and the real check

## Task 1: the `agent-device` skill

**File:** `~/.dotfiles/agents/skills/agent-device/SKILL.md` (its own git repository; `~/.claude/skills` and `~/.agents/skills` link to it). It is the owner's: change only what is listed, commit there, don't push.

- [ ] In "Session", replace `--session <name>` with the rule: inside Taskflow use `$TASKFLOW_SESSION_ID`, and `$TASKFLOW_SESSION_ID-iphone` or `-ipad` when one chat holds two devices. Outside Taskflow, any name.
- [ ] Add a section:

  > ## When the device is in use
  >
  > The error names the session that has it: a Taskflow chat ID, maybe with a device at the end.
  >
  > 1. Message that chat with `chat_send`, or `taskflow-cli session send` in a terminal. Say which device you need and for how long.
  > 2. Do other work, or end your turn. The answer arrives as a message. An agent in a terminal gets no answer: try the device again later.
  > 3. Never close another chat's session, although the error suggests that command. Only if Taskflow answers that the chat is closed may you close its session.
  > 4. If the name is no chat ID, or the chat can't receive messages, tell the user.
  >
  > When another agent asks for the device: finish the step you are on, close your session, and answer. If you need longer, say how long.

- [ ] Commit in `~/.dotfiles`: `agent-device: name sessions after the Taskflow chat, ask before taking a device`

## Task 2: the real check

A sandbox backend (`TASKFLOW_CONFIG_DIR`, `TASKFLOW_PORT_FILE`) with the desktop UI in a browser tab; don't touch the owner's running Taskflow. Cheapest models. A booted simulator stands in for the iPad, so that nobody's device is taken; boot it with `taskflow-cli sim open` and close it at the end.

- [ ] A Claude chat opens the simulator with `agent-device` and keeps it. A Codex chat is asked to take a screenshot on the same one. Expected, without the owner writing anything: Codex messages Claude, Claude closes its session and answers, Codex takes the screenshot, and both chats show who wrote what. Codex has little usage left: one run, a short prompt.
- [ ] A message to an Antigravity chat in the middle of a turn: `queued`, and it arrives when the turn ends.
- [ ] A message to a closed chat: `closed`.
- [ ] `taskflow-cli session send` from a terminal agent: arrives, and says that no reply is possible.
- [ ] A stopped chat: the message waits, "Send now" sends it.
- [ ] Restart the sandbox backend with a message queued: it is still there with its sender.
- [ ] Look through each provider's chat for a visible `[Taskflow:` line. There must be none.
- [ ] Full test run of the changed packages, split and in parallel; typecheck; lint.
- [ ] Final review by Neon over all commits of TSK-88. Then log the commits, write the handoff and set TSK-88 to In review.

The owner's own test needs a new app build and a phone build. Neither is part of this plan.
