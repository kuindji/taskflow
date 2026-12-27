# Handoff

- Part 1 of TSK-101, the setting "Never ask in bypass mode", is on `main`. This plan is part 2.
- The plan was reviewed twice (Codex: five findings, all fixed; Neon: clear).
- Section 1: done. That two answers at once reach an agent once is pinned in the drivers' own tests.
- Section 2: done. The last review (Neon) is clear. Its optional idea, to stop when iOS grants no background time, was left out: the answer may still get through.
- Task 2.3 is open. It needs the owner's iPhone and watch: locked phone, Tailscale off, watch, and that a failure notification opens its chat.
- Two answers within milliseconds can leave the chat tied to the phone. Left on purpose: the link only ever removes access.
- Simulator, seen working: the Keychain item of an older build changed to "after first unlock"; Approve and Deny with the app open, in the background and closed; success, 302, 401, 409, 500, no reply, server off, and the app killed while sending, each checked again after the 25 s; the retry from a failure notification.
- Testing there: use Notification Center, as banners vanish. At a load above about 300 the simulator shows notifications minutes late and presses miss; check SpringBoard's log before blaming the code.
- Shipping: the category comes from the Mac, so the buttons need both a new desktop release and a new phone build. The owner approved both on 2026-12-27.
