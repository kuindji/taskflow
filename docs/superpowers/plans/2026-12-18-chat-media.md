# Chat media (TSK-20) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** SDK chats show every image t3code shows (markdown images, links to images, images a tool viewed, tool-output screenshots, generated images, inline video and audio, images the owner attaches) on the desktop and in the iOS app, with click or tap to open a full-screen viewer.

**Architecture:** Copy t3code's design. A client asks the backend over its authenticated WebSocket for a short-lived HMAC-signed URL (`/api/media/<token>/<name>`) for a typed media resource. The image component loads that plain URL, so local desktops, remote desktops and the phone all work the same way. Bytes that are not files (tool-output images, uploaded attachments) are written to a per-session media store and served by the same route.

**Tech Stack:** Bun backend (`packages/backend`), shared types (`packages/shared`), React desktop chat (`packages/session-ui`, wired in `packages/ui`), Expo iOS app (`packages/mobile`, `react-native-enriched-markdown` t3 fork, a new Expo native module in Swift).

**Spec:** `2026-12-18-chat-media/00-design.md`. Everything copied from t3code comes from HEAD `9fee7d719e` (the pin `8f52da1d` has the same features and fewer fixes). TaskTray: `TSK-20`.

## Sections

Each section runs in a fresh session. Read `2026-12-18-chat-media/handoff.md` first, then `00-design.md`, then only your section.

| # | Section | Depends on |
|---|---|---|
| 0 | [Design and decisions](2026-12-18-chat-media/00-design.md) | – |
| 1 | [Shared media types and helpers](2026-12-18-chat-media/s1-shared.md) | – |
| 2 | [Backend: signed media URLs and the media route](2026-12-18-chat-media/s2-backend-media-access.md) | 1 |
| 3 | [Backend: tool-output, viewed and generated images](2026-12-18-chat-media/s3-backend-tool-images.md) | 2 |
| 4 | [Backend: image attachments in prompts](2026-12-18-chat-media/s4-backend-attachments.md) | 2 |
| 4b | [Client core shared by desktop and mobile](2026-12-18-chat-media/s4b-client-core.md) | 1 |
| 5 | [Desktop: media in the chat](2026-12-18-chat-media/s5-desktop-rendering.md) | 2, 3, 4b |
| 6 | [Desktop: lightbox and media actions](2026-12-18-chat-media/s6-desktop-lightbox.md) | 5 |
| 7 | [Desktop: attach images in the composer](2026-12-18-chat-media/s7-desktop-composer.md) | 4, 6 |
| 8 | [Mobile: media in the chat](2026-12-18-chat-media/s8-mobile-rendering.md) | 2, 3, 4b |
| 9 | [Mobile: native viewer, save and share](2026-12-18-chat-media/s9-mobile-viewer.md) | 8 |
| 10 | [Mobile: attach images in the composer](2026-12-18-chat-media/s10-mobile-composer.md) | 4, 9 |
| 11 | [Verification and final review](2026-12-18-chat-media/s11-verification.md) | all |

After 1–4b, the desktop track (5 → 6 → 7) and the mobile track (8 → 9 → 10) share nothing but Section 4b and can run in parallel.

State between sessions: [handoff.md](2026-12-18-chat-media/handoff.md).
