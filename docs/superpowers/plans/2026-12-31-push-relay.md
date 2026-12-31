# Push Relay Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement one section per session. Steps use checkbox (`- [ ]`) syntax for tracking. How sessions run: [chain.md](2026-12-31-push-relay/chain.md).

**Goal:** People with the owner's iPhone build get notifications without a push key, through a Cloudflare Worker that can't read them.

**Architecture:** The phone proves itself to the relay with App Attest and gets a sealed ticket holding its device token. It gives the ticket and a fresh message key to its paired computer. The computer encrypts each alert and sends it with the ticket; the relay opens the ticket, signs for Apple and forwards the box; a Notification Service Extension decrypts it. The relay stores nothing. A computer with its own push key keeps today's route unchanged.

**Tech Stack:** Cloudflare Workers (Wrangler 4), WebCrypto, `@noble/curves` 2, `@peculiar/x509` 3, `@levischuck/tiny-cbor`, Bun 1.5, Expo 58, `@expo/app-integrity` 58, a config plugin of our own, Swift + CryptoKit.

**Spec:** [2026-12-31-push-relay-design.md](../specs/2026-12-31-push-relay-design.md). **Task:** TaskTray TSK-118.

## Sections

| # | File | Delivers | Depends on |
|---|---|---|---|
| 1 | [01-tickets.md](2026-12-31-push-relay/01-tickets.md) | Wire contract, `packages/relay`: challenge, App Attest check, tickets | none |
| 2 | [02-relay-sending.md](2026-12-31-push-relay/02-relay-sending.md) | Signing, sending to Apple, limits, routes, deploy script | 1 |
| 3 | [03-computer.md](2026-12-31-push-relay/03-computer.md) | Registration, encryption, relay client, route choice, desktop settings | 1 |
| 4 | [04-phone-extension.md](2026-12-31-push-relay/04-phone-extension.md) | Notification extension, shared Keychain group, build checks | 3 |
| 5 | [05-phone-tickets.md](2026-12-31-push-relay/05-phone-tickets.md) | Getting, storing, renewing and dropping tickets; status lines | 1, 3, 4 |
| 6 | [06-deploy-and-verify.md](2026-12-31-push-relay/06-deploy-and-verify.md) | Both Workers live, checks on the iPhone, final review | 1–5 |

State for the next session: [handoff.md](2026-12-31-push-relay/handoff.md).

## Global Constraints

- The repo is public. No push key, key ID for the relay, sealing secret, ticket, device token or Cloudflare account ID in a file, a log, a test fixture or a commit. Agents never read a `.p8` or a Worker secret. Look through the staged diff for secrets before each commit.
- Tests make throwaway keys at run time. Fixed test vectors use obviously fake keys (such as bytes 0 to 31).
- Every Wrangler command that contacts Cloudflare runs with `CLOUDFLARE_ACCOUNT_ID` set to the account named BearingKind. The saved login also reaches other people's accounts.
- Relay addresses: production `https://taskflow-push.bearingkind.com`, development `https://taskflow-push-dev.bearingkind.workers.dev`.
- Lifetimes: challenge 5 minutes; ticket 365 days, renewed after 30; Apple signing token in 40-minute steps; notification expiry 1 hour, as today.
- Limits per 60 seconds: 30 per ticket, 60 per device token, 10 challenge and ticket requests per IP address.
- General text, exactly: `An agent needs you. Open Taskflow.`
- An own key always wins, stays in plain text, and never falls back to the relay.
- The relay never logs bodies, tickets, tokens or its signing token.
- Sending never blocks, delays or fails a chat.
- Additive protocol changes only: don't bump `PROTOCOL_VERSION`, `MOBILE_PROTOCOL_VERSION` or `MOBILE_PROTOCOL_MIN_SUPPORTED`.
- Repo rules: `bun` only, no `as any`, no disabled lint rules, no exports nobody uses, no co-author lines, stage files by name, `bun fmt <your paths>` only. Work on `main`.

## Review Focus

1. The iPhone was restarted and not unlocked yet: the general text shows with sound, and nothing crashes. Pinned in 4.1, checked by hand in 6.3.
2. A ticket is refused (sealing secret changed): the phone replaces it once. It doesn't send the refused one again or ask the relay in a loop. Pinned in 3.1 and 5.2.
3. A very long task title, or one full of emoji: the text is cut on a whole character and Apple's 4096-byte limit holds. Pinned in 3.2.
4. A key is added on the computer later, then removed: alerts move to it and back to the relay the next time the app is opened, without pairing again. Pinned in 3.3 and 5.2.
5. The saved machines can't be read at start, or a removal or re-pairing is rolled back: message keys still in use are not wiped. Pinned in 5.1.
6. A captive portal or proxy answers instead of the relay: a normal failure with a retry, not a crash or a dropped ticket. Pinned in 3.2 and 5.2.
