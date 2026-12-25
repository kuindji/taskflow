# One size for all dialog windows (TSK-94)

**Why.** The quiet restyle (TSK-54) made dialogs too small to read. TSK-87 brought alerts back to
their old size but left Commit, New Task and the other forms small, so there were two scales.

**Decision.** The owner compared three sizes in a live preview on 2026-12-25 and picked B, the
middle one, for alerts and forms alike:

- 480px wide, 20px padding, 16px between parts
- 15px title, 13px text, 32px fields and buttons

**Unchanged, by the owner's word:** Settings, Appearance, menus. Flows, Schedules and the command
palette stay with them. Dialogs opened from these panels have the common size. Dialogs that need
room (Manage backends, Crash report, Agent operations, the expanded editor) keep their own width.

**Approaches.**

- A, a small step (14/13px, 30px controls), and C, up to the alerts (16/14px, 34px): not picked.
- In code: sizes given at each call site drift apart, and parts shared with menus, such as the
  agent options, would need them passed down. Picked: the dialog surface sets CSS variables
  (`dialog-size` in `global.css`) that its text and controls read. Menus open outside the dialog's
  element, so they stay compact; the model pickers open inside it, so popovers there reset the
  variables (`menu-size`). Panels opt out with `<DialogContent compact>`.

This replaces the `message` dialogs and `lg` buttons of TSK-87.
