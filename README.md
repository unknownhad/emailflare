# Flaremail

Webmail for your domains, running in your Cloudflare account.

Flaremail uses Workers, Email Routing, Email Sending, D1, R2, Queues and Access.
It supports one owner with multiple addresses. There is no mail server or
external SMTP service to maintain.

## Features

- Inbox, sent mail, drafts, archive, starred messages, spam and trash.
- Sidebar domain navigation and domain/address filters for messages, counts and drafts.
- Search across sender names, sender addresses, subjects and indexed plain text.
- Compose, reply, To/Cc/Bcc, attachments and original `.eml` downloads.
- Read/unread, star, archive, spam and reversible Trash actions, including page-scoped bulk selection.
- Split reading or a full-width panel with double-click and **Expand message**.
- Light, dark and system themes.
- Inbox refresh every ten seconds, and when you return to the tab or reconnect.
- An optional forwarding copy to a verified address.
- Owner login through Cloudflare Access, with JWT verification in the Worker.
- Sandboxed formatted email, bounded attached-image previews, and per-message consent before external images load. Scripts, active links and other remote resources remain blocked.
- A local setup wizard with Cloudflare OAuth and API-token options.

Cloudflare currently documents [Email Sending](https://developers.cloudflare.com/email-service/) as beta and [transactional-only](https://developers.cloudflare.com/email-service/reference/faq/). Marketing is prohibited. Check that your intended use is supported before enabling outbound mail. Sending to arbitrary recipients also requires a supported paid plan and quota.

## Screenshots

Screenshots use example messages and addresses. Items marked **Soon** are not
available yet. Select an image to view it full size.

**Light inbox with configured-domain navigation**

[![Flaremail light-theme inbox showing example messages, unread counts and domain navigation](docs/screenshots/mail-01-inbox.png)](docs/screenshots/mail-01-inbox.png)

| Full-width reading in dark mode | Compose with multiple addresses |
| --- | --- |
| [![Flaremail dark-theme full-width reader displaying formatted example mail and a safe attached image](docs/screenshots/mail-02-reader-dark.png)](docs/screenshots/mail-02-reader-dark.png) | [![Flaremail compose window with example From, To and Cc addresses and an unsent draft](docs/screenshots/mail-03-compose.png)](docs/screenshots/mail-03-compose.png) |

[Recreate these screenshots locally](docs/screenshots/README.md#mailbox).

## Install

Requirements:

- Node.js 24+ and npm.
- A Cloudflare account with Workers, D1, R2 and Queues available.
- Domains managed through Cloudflare DNS.
- Cloudflare Zero Trust with a login provider or One-time PIN.
- An owner/recovery email outside the domains you are setting up.

Cloudflare usage can incur charges. The installer does not change subscriptions.

```sh
npm ci
npm run setup
```

Open the full launch URL printed in the terminal. It contains a temporary setup key; reopen that URL if you reload the page.

Follow the **[setup guide](docs/QUICKSTART.md)** to connect Cloudflare, configure
Access, deploy and test one alias before moving the rest.

The installer does not replace MX records, change sender DNS, modify catch-all rules or delete mail. It refuses existing resource names rather than taking over another deployment. Receiving-route changes need a separate preview and confirmation.

Stop the installer when finished. The mailbox runs on Cloudflare without it. Keep the setup port local; do not expose or tunnel it.

See [docs/INSTALLER.md](docs/INSTALLER.md) for token permissions, Access configuration, retries, rollback and manual installation.

## Usage and safety

Flaremail is a single-user beta, not a shared mail service. Opening a message
marks it read; **Mark as unread** restores its unread state. Trash keeps the
original message and attachments.

External images load only when you allow them for that message view. Loading
them can reveal your IP, site cookies and that you opened the email. Some
tracking-like images are filtered, but not all tracking can be detected.
Unsubscribe links require manual review.

See [usage and safety](docs/USAGE.md) for controls, limits and sending policy.
Attachments are not malware-scanned, and stored mail is not end-to-end encrypted.

## How it works

```text
Incoming mail -> Email Routing -> Worker
                                  |-> R2: original MIME
                                  |-> D1: message index
                                  |-> Queue -> parser -> R2: bodies and attachments
                                  `-> optional forwarding copy

Browser -> Access -> Worker: JWT, owner and origin checks -> UI/API -> D1 + R2

Compose -> D1: send reservation -> R2: archive -> Queue -> Email Sending
```

Queues contain message IDs, not mail bodies. R2 has no public URL or bucket domain. The Worker checks authentication before serving the UI, API or downloads. `workers.dev` and preview URLs are disabled.

This is not end-to-end encryption. Cloudflare and account administrators can access stored messages.

Only Mail is implemented. Flare Calendar, Flare Calls, Flare Drive, Tasks and
Google connections are planned. See the [code layout](docs/ARCHITECTURE.md)
for module boundaries.

## Search

Search uses D1 FTS5 and matches word prefixes. Multiple words must all match. It currently indexes sender fields, subjects and message text, with inbound text limited to the first 262,144 UTF-16 code units.

The search box searches across folders other than spam and trash, while keeping the selected domain and address filters. Recipients, attachments and drafts are not searched. Quoted phrases and operators such as `from:`, `after:` and `has:attachment` are not supported yet.

The [search tasks](TODO.md#search) cover operators, filters, result highlighting and larger mailboxes.

## Configuration and credentials

The repository is `flareemail`; the app is called Flaremail. Package names,
resource names and `EMAILFLARE_*` settings retain Emailflare for compatibility
with existing installations.

Private configuration, installation journals and routing snapshots are stored outside the checkout:

| Platform | Default directory |
| --- | --- |
| Windows | `%LOCALAPPDATA%\emailflare` |
| Linux / macOS | `$XDG_CONFIG_HOME/emailflare`, or `~/.config/emailflare` |

Set `EMAILFLARE_HOME` to use another directory outside the source tree. `EMAILFLARE_INSTANCE` selects an installed instance; otherwise CLI commands use the last active one.

API tokens entered in the wizard stay in process memory and must be entered again after restart. Wrangler stores OAuth credentials in the separate `cloudflare-auth` directory under private state, or its configured OS credential backend. Your normal Wrangler login is not replaced.

Instance files contain addresses, account/resource IDs and Access settings, but not pasted API tokens. Keep this directory private, restrict its OS permissions and back it up separately. Do not commit it or include it in issue reports.

## Development and deployment

```sh
npm run check          # TypeScript, backend/installer tests and build
npm run test:browser   # Mailbox and installer browser tests
npm run scan:public    # Source and Git index privacy checks
npm run scan:history   # Reachable historical files and commit metadata
npm audit
```

Tests use local Worker resources and example messages; sending and provisioning
APIs are mocked. Test login, delivery and backup restoration on your own
installation. The project has not had an independent security audit.

`npm run dev` starts the local UI. `npm run dev:worker` uses the active private config and still requires Access authentication.

After setup:

```sh
npm run deploy
npm run db:remote
npm run verify:private -- https://inbox.example.com
```

Review migrations before running `db:remote`. Token-based CLI deployments need `CLOUDFLARE_API_TOKEN` in the terminal environment; OAuth deployments use the setup login. Do not save tokens in source files or shell history.

## Known limits

- No conversation view, reply-all, forwarding UI, labels, general-purpose filters, contacts, calendar or scheduled sending yet.
- Spam rules support sender/subject matching now. Source-IP rules are stored for trusted future adapters only because the current email event does not expose a trusted source IP.
- External images require per-view consent; the browser then contacts those servers directly, revealing IP/open information and potentially site cookies. Known trackers are filtered, but arbitrary images can still track. Other remote resources and active links stay blocked.
- No IMAP/POP service, mail-history importer, multi-user hosting or offline cache.
- Drafts save text and recipients, not attachments. Reattach files when reopening them.
- Trash is retained indefinitely; there is no permanent-delete UI or retention policy.
- Message display is capped at 2,097,152 UTF-16 code units each for text and HTML. Original MIME is retained.
- Inbound MIME parsing is bounded by message size, aggregate headers, part count, nesting depth and forwarded-address count; malformed mail remains available as the original `.eml`.
- CID/data raster images support PNG, JPEG, GIF and WebP, up to 2 MiB and 16 megapixels each; CID previews total at most 8 MiB and message previews process at most 24 images. Unsupported attachments remain download-only.
- Attachments are not malware-scanned. Spam classification and bounce/event handling are limited.
- Provider acceptance does not mean delivery. An uncertain send is recorded as `send_unknown` and is not automatically resent.
- Sent `.eml` files are local archives, not the final wire message generated by Cloudflare.

Planned work and dependencies are tracked in [TODO.md](TODO.md).

## Maintenance

Back up both D1 and R2: a database export does not include message objects. Test restoration before relying on the mailbox for important mail. [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) covers database recovery, not R2.

Monitor the main and dead-letter queues, parse failures, failed/unknown sends, forwarding failures and Cloudflare quotas. Keep the independent owner email protected with MFA.

For receiving rollback, restore only the selected exact-address rules from the private routing snapshot. Do not restore an entire zone or delete stored mail. Existing mail in other providers is not imported or deleted.

See [SECURITY.md](SECURITY.md) for access controls, storage handling and reporting.

## Contributing

```sh
git config core.hooksPath .githooks
npm run scan:public
npm run export:template
```

The hook checks staged files. Source exports exclude configuration, credentials,
mail, logs and build output. Review diffs and commit metadata too; the scanner
cannot catch every secret.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before opening a PR. Maintainers can find
repository settings and release checks in [docs/RELEASING.md](docs/RELEASING.md).

## License

No license has been selected. Flaremail is not an official Cloudflare product.
