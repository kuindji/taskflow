# Push relay

Apple accepts a push key only from the team that signed the app. People who install someone else's build of Taskflow for iPhone can't have that key, so this Cloudflare Worker holds it and sends their notifications for them.

It can't read them. The computer encrypts each notification for the phone, and the relay adds a fixed text that shows if the phone can't decrypt it. The relay stores nothing. A phone proves with App Attest that it runs the real app and gets a sealed ticket, which its computer sends along with every notification.

The design is in [2026-12-31-push-relay-design.md](../../docs/superpowers/specs/2026-12-31-push-relay-design.md).

## Try it on this computer

```bash
bun test
bun run smoke
```

The second one runs the relay in Cloudflare's runtime with throwaway keys. Neither needs a Cloudflare account or contacts Apple.

## Deploy

There are two deployments. `production` serves the TestFlight and App Store app, `dev` the development app with Apple's sandbox.

```bash
bunx wrangler whoami               # lists the accounts you can reach
export CLOUDFLARE_ACCOUNT_ID=…
bun scripts/deploy.ts dev
```

Keep the variable set for the commands below too. A login can reach several accounts. The deploy script refuses to run without it, but `wrangler secret` doesn't check.

## Secrets

Run these in this folder. They are for `dev`. For the other deployment, change `dev` to `production` in all four and use its own key and a new sealing secret. A command that names the wrong one replaces that deployment's secret, which can cancel all its tickets. Until all four are in, requests get a 500 or a "has a problem" answer.

| Secret | What it is |
|---|---|
| `APNS_KEY` | The push key, the whole `.p8` file |
| `APNS_KEY_ID` | Its ID, 10 characters |
| `APNS_TEAM_ID` | Your Apple team ID |
| `SEALING_SECRET` | 32 random bytes in base64. Seals the tickets |
| `SEALING_SECRET_PREVIOUS` | Only while you change the sealing secret |

```bash
bunx wrangler secret put APNS_KEY --env dev < AuthKey_….p8
bunx wrangler secret put APNS_KEY_ID --env dev
bunx wrangler secret put APNS_TEAM_ID --env dev
openssl rand -base64 32 | bunx wrangler secret put SEALING_SECRET --env dev
```

Cloudflare never shows a secret again. To change the sealing secret without a gap you need the old value, so save it in your password manager first and pipe it in from there instead.

## Change the sealing secret

Without a gap:

1. Put the current value in `SEALING_SECRET_PREVIOUS`.
2. Put a new value in `SEALING_SECRET`.
3. Phones renew tickets that are over 30 days old when they connect. After a year no old ticket is valid, and you can run `bunx wrangler secret delete SEALING_SECRET_PREVIOUS --env production`. If you delete it sooner, phones that still have an old ticket get nothing from a computer until they connect to it again.

After a leak, put a new `SEALING_SECRET` and make sure `SEALING_SECRET_PREVIOUS` isn't set. All tickets stop working at once, and each phone gets a new one the next time it connects.

## Block a phone

Add the hash of its device token to `BLOCKED` in `wrangler.jsonc`, separated by commas, and deploy. The log shows the hash when a phone goes over a limit. If you have the token instead, copy it in lower case and run this, which keeps it out of your shell's history:

```bash
pbpaste | tr -d '[:space:]' | shasum -a 256 | cut -c1-32
```

A changed sealing secret doesn't lift a block. A new device token does, and a phone gets one when the app is reinstalled.

## Limits

The Worker allows 30 notifications a minute per ticket, 60 per phone, and 10 challenge and ticket requests per IP address. Cloudflare counts them per location, so they are approximate.

Refused requests still count towards your Cloudflare plan. For the production domain, add a rate limiting rule under Security > Security rules in the dashboard that blocks an IP address over 100 requests in 10 seconds. It acts before the Worker runs. The free plan can't match a hostname, so match the paths: `(http.request.uri.path in {"/v1/challenge" "/v1/tickets" "/v1/notifications"})`. The rule then covers these paths on every site of the domain.

## Run your own

You need your own build of the app, signed by your team. Change the names, the bundle IDs and the domain in `wrangler.jsonc`, deploy, enter your secrets, and build the app with your relay's address in `TASKFLOW_RELAY_URL`. If only you use the build, skip the relay and add your push key in Taskflow's settings.
