# Push relay, so other people get notifications without a key

TaskTray: TSK-118. Builds on `2026-12-23-ios-push-notifications-design.md` (TSK-60).

Status: approved by the owner on 2026-12-31.

"My call" marks a choice the owner has not made. The rest is the owner's decision, or how
the code, Apple or Cloudflare works today.

## Why

Apple only accepts a push key from the team that signed the app. Someone who installs the
owner's iPhone build can't use a key of their own, so today they get no notifications while
the app is closed. The owner's key can't go into the app or the repo, which is public.

## Goals

- A person with the owner's iPhone build turns on "Show notifications" and gets them. No key,
  no account, nothing to set up on the computer.
- Neither the relay nor Apple can read what a notification says.
- The relay stays safe with its source public.
- It also works for computers running Linux and Windows, which have no push key setting today.

## Non-goals

- Accounts, a database, usage statistics.
- Getting the app to other people (public TestFlight or App Store). That is a separate step.
- Sending Approve and Deny through the relay. They go straight from the phone to the computer.
- Android.
- Apple's fraud receipts for App Attest.

## What would make it a failure

- A secret in the repo, a log or a build.
- Someone using the relay to send their own text to phones.
- The owner's own-key route getting worse.
- A relay problem delaying or breaking an approval in the chat.

## Approaches

1. **A relay on a Cloudflare Worker. Picked by the owner.** No server to run. A Worker can't
   keep state on its own, so the design avoids needing any.
2. A relay on a normal server. Full control over HTTP/2, but a machine to maintain. This was
   the fallback if Workers couldn't reach Apple.
3. Expo's push service. Little work, but it would hold the owner's key and see the traffic.

Checked on 2026-12-31 with a throwaway Worker in the BearingKind account, since deleted: 12 of
12 POST requests from a deployed Worker reached Apple's production and sandbox hosts and got
Apple's own `403 MissingProviderToken`. It ran from one Cloudflare location. Cloudflare doesn't
document this HTTP/2 support. Local `wrangler dev` can't reach Apple. `redirect: "error"` in
`fetch` throws before sending, so use `"manual"`.

## The parts

```
phone  -- device token + app proof -->  relay
phone  <------- sealed ticket --------  relay
phone  -- ticket + message key ------>  computer      (existing paired connection)
computer -- ticket + encrypted text ->  relay  -->  Apple  -->  phone decrypts and shows it
phone  -- Approve / Deny ------------>  computer      (as today)
```

### The relay

A new workspace package, `packages/relay`. Its address is `https://taskflow-push.bearingkind.com`
(the owner chose bearingkind; the name is my call), a Worker custom domain in the BearingKind
Cloudflare account. The name was free in DNS on 2026-12-31.

Three requests:

- **Get a challenge.** A random value and a time, signed by the relay. Valid for 5 minutes.
- **Get a ticket.** The phone sends the challenge, its device token, bundle ID, environment and
  its App Attest proof.
- **Send a notification.** The computer sends the ticket, the encrypted box, a group ID and an
  expiry time.

The relay builds Apple's payload itself from fixed parts and the box. A sender can't set the
visible text, the sound or anything else, so a stolen ticket alone can only produce the general
text. Someone who copies both the ticket and the message key from a computer can write alerts for
that phone. That takes access to the user's own files there. It ends when the phone unpairs, or an
hour after it renews the ticket, which also replaces the message key. The hour is there for
notifications already on their way.

The relay never logs request bodies, tickets, tokens or Apple's signing token.

### App check without a database

- The phone makes a new App Attest key for each ticket and has Apple attest it. The attested
  value is the relay's challenge plus a hash of the device token, bundle ID and environment.
- The relay checks its own signature and the time on the challenge, then everything Apple lists:
  the certificate chain up to Apple's App Attest root, the nonce, the key ID, the app ID, a
  counter of 0, and the production or development marker. Newer iOS versions also say how the app
  was distributed; when that is there, it must fit the deployment.
- The proof shows that the real app sent this device token, not that the token is that phone's own.
  Someone who learns another phone's token could get a ticket for it and send it the general text.
  Tokens aren't public, so this is accepted (my call).
- Replaying a proof within the 5 minutes only gives a ticket for the same phone with the same
  ticket ID, which is derived from the challenge. So nothing needs to be remembered. Assertions and their counters aren't used.
- `@expo/app-integrity` provides the phone's side.
- App Attest doesn't work on every device. Such a phone gets no notifications through the relay, and
  the app says so. There is no weaker second check (my call).

### Tickets

- The device token, bundle ID, environment, a random ticket ID and the issue time, encrypted
  with the relay's sealing secret. Only the relay can open it.
- One per paired computer, so one busy computer doesn't use up another's rate limit.
- Valid for one year. The phone renews it on a connection once it is over 30 days old (my call).
  A pairing's 90 days restart with every use, including Approve from the lock screen, so a shorter
  ticket would run out for someone who only answers from there.
- The phone asks for one only when notifications are wanted (the switch, or a chat set to On) and
  iOS allows them.
- **Revoking:** a single ticket can't be cancelled before it expires, because nothing is stored.
  The phone deletes the message key when it unpairs, and when the computer says it is no longer
  paired. Whatever still arrives with that ticket shows the general text. It is silent when iOS runs the extension, which it may skip.
- **Blocking:** a list in the Worker's configuration refuses a phone by a hash of its device token.
  The hash doesn't depend on the sealing secret, so a block survives a change of it. The relay logs that hash, and nothing else about the phone, when a limit is hit.
- **Changing the sealing secret** cancels all tickets. For a planned change the relay also accepts
  the previous secret, if one is set, so phones can move over without a gap. After an emergency
  change, each phone gets no notifications from a computer until it connects to it again.

### Encryption

- The phone makes a random 256-bit message key per paired computer, with a random key ID, and
  gives both to the computer over the paired connection.
- The computer encrypts with AES-256-GCM: the text, whether it can be answered by button, the
  chat's ID for grouping, and all of today's `taskflow` data (pairing ID, session, request,
  outcome). It pads the contents so their length says little.
- A Notification Service Extension on the phone decrypts it and fills in the text, the buttons'
  category, the thread and `userInfo.taskflow`. The tap, the buttons and the clearing of old
  notifications then work on the same data as today.
- The keys are in the Keychain in a group shared by the app and the extension, readable after the
  first unlock, on this device only. The saved machines and their tokens stay where they are, so
  the extension can't read them.
- If the extension can't decrypt, the general text shows: "An agent needs you. Open Taskflow."
  With an unknown key ID it is also silent. If iOS doesn't run the extension at all, the general text
  shows with sound.
- The own-key route stays exactly as it is, in plain text through Apple (my call). Encrypting it
  would lose the text and the buttons whenever decryption fails, such as after a restart before the
  first unlock. On the relay route that is accepted.
- The computer keeps the ticket and the message key with the pairing record, in a file only the
  user can read. On Windows that rests on the user's profile folder being private, as it is for the
  rest of Taskflow's data.

What others still see:

| | Cloudflare and the relay | Apple |
|---|---|---|
| Time of each notification | yes | yes |
| Ticket | yes | no |
| Device token, bundle ID | inside the relay, while sending | yes |
| Group ID (a keyed hash of the chat's ID) | yes | yes |
| Key ID, rough size | yes | yes |
| The computer's and phone's IP address | yes | not the computer's |
| Text, chat, request and pairing IDs | no | no |

### Which route a computer uses

- **An own key wins** whenever one is set. Its errors are shown, and there is no silent switch to
  the relay.
- Without one, the relay is used if the phone gave a ticket.
- The phone registers first and learns the route. It asks the relay for a ticket only when the
  computer has no key, so the owner's own setup never contacts the relay.
- There is no separate switch for the relay on the computer. "Show notifications" is off by
  default, and turning it on is the consent (my call).

### Errors

The relay answers the computer in the terms `apns-client.ts` already uses:

- **Dead device token:** the registration is dropped until the phone registers again, as today.
- **Ticket refused** (expired, or sealed with an old secret): the computer drops the ticket. The
  phone gets a new one the next time it connects.
- **Try again later:** with a wait time, for Apple's limits, Apple's errors and the relay's own
  rate limit. The existing single retry applies.
- **The relay's key is refused:** nothing the user can fix. It reads "Taskflow's notification
  service has a problem", not today's "Check the key ID and team ID".
- **Relay unreachable:** like Apple being unreachable today.

The reading of Apple's answers is shared code, used by the computer and the relay.

### Signing for Apple

Apple allows a new signing token at most every 20 minutes per connection, and a Worker runs as
many copies at once. Every copy must therefore produce the same token without talking to the
others: the issue time is rounded down to a 40-minute step, and the signature is deterministic
(RFC 6979). WebCrypto's signatures are random, so this needs a small library such as
`@noble/curves`.

### Rate limits

Cloudflare's rate limit binding, with starting values that are my call:

- 30 notifications a minute per ticket, and 60 per device token, however many tickets it has.
- 10 challenge and ticket requests a minute per IP address.

The binding is approximate and counts per Cloudflare location, so it stops floods but isn't an
exact cap. Everything malformed or unsigned is refused before Apple is contacted. Refused
requests still count towards the Cloudflare plan's daily allowance, so a rate limiting rule on the
domain stops floods before they reach the Worker.

### Secrets

- The relay gets a push key of its own if Apple's limit on keys allows it (my call). Then revoking
  one after a leak doesn't break the other. Otherwise it shares the owner's.
- Worker secrets: the push key, its key ID, the team ID, the sealing secret and, during a change,
  the previous one. The owner enters them with `wrangler secret put`; agents never read them.
- The first commit of `packages/relay` adds `.dev.vars*`, `.env*`, `.wrangler/` and `*.p8` to its
  `.gitignore`.
- The Wrangler config holds no secret and no account ID. The login used here can reach several
  Cloudflare accounts, some of them other people's, so the deploy script refuses to run without
  an explicit account ID in the environment.
- Tests make throwaway keys. Staged files are checked for secrets before each commit.

### The relay's address

Built into the phone app, not a setting, because a relay only works for the build whose team it
belongs to. The computer gets the address with the ticket and accepts HTTPS only. People who
build the app themselves set their own address at build time, or none, and then use their own
key as today.

### Development

A second deployment serves `com.bearingkind.taskflow.dev` with Apple's sandbox and its own
secrets, on a `workers.dev` address. Each deployment accepts one bundle ID and one environment.

## What people see

- **Phone, Settings:** the line under the switches says notifications also arrive while the app is
  closed, as today. New cases: the relay couldn't be reached, and this device can't use it.
- **Desktop, Settings → Mobile Access:** the push key becomes optional. Without one the row says
  "Notifications go through Taskflow's relay, which can't read them. Add your own key only if you
  build the iPhone app yourself." On Linux and Windows it shows the first sentence only.
- **Send test** works on both routes.

## Older versions

- **Older phone, newer computer:** no ticket. The own-key route works as today. Without a key
  the phone shows today's message.
- **Newer phone, older computer:** it ignores the new fields. With a key it works as today.
  Without one, the phone asks to update Taskflow on that computer.

## Checks

- Automated: the relay's attestation check against certificates made in the test, plus one real
  attestation recorded from the dev app if it holds nothing private; every way a proof, challenge
  or ticket can be wrong; both sealing secrets; Apple's answers against a fake; the same signing
  token from two separate copies; encryption between the computer's code and the Swift code with
  fixed test values; route choice; old and new versions in both directions; no secret or token in
  logs.
- On the owner's iPhone with the dev app and the sandbox relay: phone locked, app closed,
  right after a restart before the first unlock, Approve from the lock screen, tap to open,
  grouping and clearing, unpaired computer.
- On TestFlight with the production relay, on a computer without a key.

## What the owner does

1. Approve deploying each of the two Workers.
2. Create a production and a sandbox push key for the relay, or reuse the existing ones if Apple
   allows no more. A `.p8` can be downloaded only once. Then enter the secrets for each Worker.
3. Try it on the iPhone.

## Left to the builder

Message names and field layout, the ticket's exact format, how the extension target is added to
the generated Xcode project, wording of status lines, and the order of the work. The relay has to
be live before a phone build that uses it ships.
