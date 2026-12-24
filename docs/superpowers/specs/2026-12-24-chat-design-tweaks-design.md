# Chat design tweaks

2026-12-24. TSK-80, TSK-81 and three more points from the owner. Desktop chat (`packages/session-ui`, `packages/ui`).

The owner approved the look, motion and spacing in `2026-12-24-chat-design-tweaks-preview.html`. Open it in a browser. Where this text and the preview differ, this text wins. The preview's sidebar and chat text are only a sketch.

## Why

The chat should be quieter. Baby Sleep's orange turns brown when it is mixed into dark plum, the input box stands out too much, requests float as separate cyan cards, and the agent's notes to itself take as much room as its replies.

## Goals

1. Notes between steps fold into the step groups. Replies stay visible at full brightness.
2. No brown in Baby Sleep.
3. A calmer input box, with the app's structure kept.
4. Questions, key requests and approvals come out from behind the input box.

**Not in scope:** typing answers in the main input box, redesigning the phone app, changing the tints of other themes.

**It fails if** a message meant for the owner gets folded away, or the input box stops looking like the app's own.

## Approaches

| Part | Picked | Not picked |
|---|---|---|
| Note or reply | The provider's own mark, saved in the existing `phase` field | Guess from length or position: today's position rule greyed out a real reply |
| Colour | Theme variables that only Baby Sleep overrides | Neutral hardcoded for every theme |
| Requests | One attached panel holding the existing forms | Restyle three separate cards |
| Custom answer | Own field in the panel, so normal messages can still be sent | t3code's way: the main input box takes the answer |

## 1. Notes and replies

**Evidence.** In the 25 most recent Claude chats, 289 messages ended with `tool_use` (none over 400 characters) and 85 with `end_turn` (none followed by more work in the same turn). In the 60 most recent Codex chats, all 156 messages had a `phase`.

**Claude driver.** `message_delta` carries `delta.stop_reason`; the driver ignores it today. The text item is usually finished before it arrives, so the mark needs a second `item.upsert` for every text item of that message.

- `tool_use` → `commentary`
- `end_turn`, `stop_sequence` → `final_answer`
- `tool_use` where the tool is `AskUserQuestion` or `ExitPlanMode` → `final_answer`: text right before a question or a plan is for the owner
- anything else, or none → no mark

Codex already sets `phase`. Later upserts must not drop the mark, and it must survive a reload of the chat.

**When a message folds**

- `final_answer`: never.
- `commentary`: once anything else from the agent follows it in the same turn.
- No mark (other agents, older chats): once a tool call or reasoning follows it in the same turn.
- A message with images: never.

Until it folds, a message shows normally, not greyed. So text can be read while it is written, and the last message is always visible.

**In the group.** A folded note joins the steps around it, in order, as muted text rendered with the same markdown. Steps on both sides of a note become one group. The header text and its counts stay as they are; notes aren't counted. A group with only notes is titled "Notes".

With "hide work details" on, folded notes are hidden like the other steps.

**Phone.** It shares `segments.ts`. It keeps its layout and doesn't fold, but it must stop greying `final_answer` messages.

## 2. Colour (TSK-81)

Add theme variables for the owner's message fill, its border, and the selected and hovered row fills. Their defaults give exactly today's colours. Baby Sleep overrides them:

- message: 9% foreground over the card, no visible border
- selected row: 10% foreground; hover: 5%

Use them for the message bubble, project and task rows in the sidebar, file tree rows, the slash menu, and the chosen option in session options. Orange stays for primary buttons, the working dot and icons that need attention.

Disabled primary buttons in the panel and the fill behind Stop become neutral in every theme.

## 3. Input box

Both layers, the sizes, radii, text and buttons stay as they are on `main`. Changes:

- The inner border is 5% foreground over the box's fill, 15% on focus. No glow.
- Plan mode and dragging a file over it keep their coloured borders.
- TSK-80: the visible gap between paperclip and gear equals the gap from the box's edge to the paperclip, about 16px. Measure the drawn icons, not their buttons.

## 4. Request panel

- One panel for all open requests, attached to the top of the outer input layer and inset 32px on both sides. That is the layer's corner radius, so the panel meets its straight edge. The layer is see-through, so the panel ends there and doesn't run underneath.
- Neutral fill, darker than the input box, 16px top corners. Only the icon is coloured, with the theme's accent. Selected options use a neutral fill and an accent radio or checkbox.
- Each request has a header with icon, title and arrow. Clicking it collapses the request to one line with a short summary.
- Several requests: oldest first and open, the rest collapsed. Opening one collapses the others. Answering one opens the next.
- Error and other notices stay above the panel. A long request scrolls inside it; today's height limit stays.
- Typed text, selections and errors survive collapsing. A failed answer keeps its request open with the error visible.
- Plan approvals that are shown in the chat stay there.

**Spacing.** 14px above, below and to the right of the last row (field and buttons), also while the last option is hovered. With options, the text in the custom answer field lines up with the option names, so the field itself starts 11px further left. Without options the field starts at the question's left edge.

## 5. Motion

| What | Time | Easing |
|---|---|---|
| Open: panel, request, step group | 420ms | `cubic-bezier(0.22, 1, 0.36, 1)`, the app's `EASE_OUT` |
| Close | 300ms | `cubic-bezier(0.32, 0.72, 0, 1)` |

The panel rises from behind the input box, and its content fades in slightly later. A closing panel keeps its content until it is gone. A chat that is scrolled to the end stays there while the panel moves. Nothing moves when the system asks for reduced motion, or for requests already open when a chat is shown.

## 6. Phone app

Sections 1, 2, 4 and 5 apply to the phone app, with these differences:

- The panel is inset 12pt from the input capsule and runs under it. The input box itself doesn't change.
- Targets are at least 44pt high. Options have radio marks or checkboxes.
- A key's field takes the full width, with Decline and Save under it. An approval has "•••" on the left, Deny and Allow once on the right.
- With one question or one key, the field stays in view next to or above the button. With several, each field scrolls with its question and only the buttons stay.
- The panel takes at most 60% of the chat, or what the keyboard leaves. A form that needs more scrolls, with a thin line above its last row.
- The status line above the input box is hidden while something is waiting for an answer.

## Order

Three commits on `main`: notes and replies, then colour and input box, then panel and motion.

## Checks

- Driver tests: each stop reason, several text blocks in one message, a question right after text, an interrupted message.
- Fold rules: each mark, no mark, images, a reply followed by background work in the same turn.
- Panel: collapse keeps typed text, answering opens the next, a failed answer.
- By eye in the real app: Baby Sleep, one other dark theme and one light theme, with the gaps measured.

## Left to the builder

Names of variables and components, how the panel shares code with the three forms, and how the mark reaches the text items.
