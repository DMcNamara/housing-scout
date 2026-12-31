# Cloudflare Email Worker — Housing Scout Inbound Email

Receives forwarded saved-search alert emails for `hunt-<alias>@inbound.<domain>` via Cloudflare Email Routing, enforces a 2 MB size ceiling, parses MIME with `postal-mime`, signs the payload with HMAC-SHA256, and POSTs to Housing Scout's `POST /api/webhooks/inbound-email` endpoint.

This keeps Resend's 100/day free tier reserved strictly for outbound digests and notifications.

## Setup

1. Copy `wrangler.toml.example` to `wrangler.toml` and set `WEBHOOK_URL` to your deployed API URL (`https://<api-host>/api/webhooks/inbound-email`).
2. Install dependencies (outside the monorepo workspace):
   ```bash
   cd infra/cloudflare-email-worker
   npm install
   ```
3. Store the shared HMAC secret (must match `INBOUND_EMAIL_WEBHOOK_SECRET` on `housing-scout-api`):
   ```bash
   npx wrangler secret put INBOUND_EMAIL_WEBHOOK_SECRET
   ```
4. Deploy the worker:
   ```bash
   npx wrangler deploy
   ```
5. In Cloudflare Dashboard -> Email -> Email Routing -> Routing Rules, create a **Catch-all address** rule sending to this Worker (`housing-scout-inbound-email`).
6. Configure `INBOUND_EMAIL_DOMAIN` on `housing-scout-api` (for example `inbound.example.com`) so owners see their full forwarding address on `/hunts/:huntId/ops`.

## Gmail Forwarding Setup

When a user sets up automatic forwarding in Gmail to `hunt-<alias>@inbound.<domain>`, Google sends a confirmation email from `forwarding-noreply@google.com`. The API detects it deterministically (outside the LLM splitter), relays the confirmation code and verified Google link to the hunt owner's email, and displays it on the Owner Ops page.
