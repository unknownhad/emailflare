# Security

Flaremail is a single-owner application. Cloudflare and administrators with access to the account, Worker or storage can read the mail. It is not end-to-end encrypted and has not had an independent security audit.

## Access controls

Cloudflare Access should protect the entire inbox hostname. The Worker also verifies the JWT's RS256 signature, issuer, audience, expiry, required claims and exact owner email against the Access JWKS. An email header alone does not grant access. Missing Access configuration leaves the mailbox locked.

UI assets, API requests, original messages and attachment downloads all pass through the Worker. Alternate hostnames are rejected; `workers.dev` and preview URLs are disabled. `/healthz` is anonymous and returns no mail data.

Writes require the configured Origin. Cross-site browser mutations are rejected and no wildcard CORS access is granted. Opening a message uses an explicit POST to persist read state; GET previews and downloads are read-only. Bulk mutations are limited to 50 explicit IDs and never permanently delete content. Sessions remain subject to Access expiration and revocation settings.

New installer-created Access apps and owner policies use a 24-hour session.
Existing apps need an explicit dashboard change; the Worker still rejects
expired tokens. Longer sessions increase stolen-cookie exposure, so keep MFA
and use shorter timeouts on shared devices. The appearance control stores only
`flaremail.theme` (`light`, `dark` or `system`), never authentication tokens or
mail content.

## Message content and storage

Original MIME, bodies and attachments are stored in private R2; D1 holds the message index and drafts. The bucket must have no public URL or custom domain.

Incoming HTML is untrusted. Formatted HTML is the default when available and
remains in a sandbox without scripts or same-origin privileges; plain text is
always selectable. Scripts, forms, links, remote CSS, SVG and other active
markup are removed.

CID previews go through the authenticated Worker, require an attachment belonging
to that message, inspect bounded raster headers and return data URLs rather
than publicly accessible attachment URLs. PNG/JPEG/GIF/WebP images are limited
to 2 MiB, 8,192 pixels per dimension and 16 megapixels each. Client previews
limit CID data to 8 MiB and process at most 24 images; no image decoder runs in
the Worker. Unsupported files remain download-only; this is not malware scanning.

External images are blocked by default, then enabled only after an explicit
warning-backed click for the current message view. Loading is direct from the
browser, never an arbitrary-URL Worker proxy. Only validated HTTPS image
references are restored; credentials in URLs, literal IPs, common LAN hostnames and the
inbox/Access origins are rejected. Known pixel/hidden/tracker-like images
remain blocked, but arbitrary images can still track the user. Referrers are
suppressed. Credentialless iframes provide browser-dependent extra isolation;
do not promise that every browser omits third-party cookies. IP/open information
and site cookies can be exposed after consent. Closing/reopening clears consent.

General attachments download as octet-stream with safe filenames; Unicode and
control-character edge cases are normalized before response headers.

Inbound MIME is capped at 25 MiB, 256 KiB of aggregate headers, 4,096 parts, 20 levels of nesting, 8 inline `message/rfc822` levels and 4,096 forwarded addresses; at most 100 decoded attachments are indexed. A rejected parse keeps the original `.eml` and marks the message as a parse error rather than rendering partial content.

Responses use `Cache-Control: no-store, private`, a restrictive Content Security Policy, no-referrer, nosniff and frame protection. The app does not intentionally log message content, addresses, request bodies or Access tokens. Cloudflare account access/audit logs may still exist.

## Sending

From addresses are restricted in both the application and the email binding. D1 enforces send budgets. Input validation rejects header injection, invalid recipients and oversized requests.

Idempotency keys and atomic claims limit duplicate sends. If a provider call has an unknown outcome, the app records `send_unknown` rather than automatically trying again. Check provider status before creating another send.

## Local setup

The installer listens on `127.0.0.1` and requires a random launch key on every API request. It checks Host, Origin and fetch metadata. Do not expose or tunnel its port.

Pasted API tokens stay in process memory. Wrangler manages OAuth credentials in a separate external directory. The installer discards raw CLI output and does not intentionally save credentials to browser storage or logs.

Private configuration and routing snapshots contain account/address metadata. Keep them outside Git, restrict OS permissions and back them up privately.

Setup does not change billing, shared identity providers, existing MX records or sender DNS. Receiving-route changes need a preview, confirmation and tested owner login. Provisioning is not atomic: a crash or concurrent administrator change can leave partial state. Keep the private journal and routing snapshots until recovery is complete.

## Remaining work

- Review Access policies, DNS and bucket privacy after every installation.
- Complete live login, delivery, forwarding and restore tests; installer tests mock the Cloudflare control plane.
- Add attachment scanning, better spam handling, automated backups, retention and delivery/bounce monitoring.
- Test recovery from queue, indexing and forwarding failures. Inbound delivery is not an exactly-once or loss-proof process.
- Maintain dependencies and HTML-handling tests, and arrange an independent security review.

The [TODO list](TODO.md) tracks this work. The source/index privacy scan is a useful check, not a complete secret detector; review staged diffs, history and commit metadata before publishing.

## Reporting

Use **Security → Report a vulnerability** for private reports. If that option
is unavailable, ask the maintainer for a private channel rather than posting
details in a public issue. Do not include credentials, real messages, raw mail
exports or production database dumps.
