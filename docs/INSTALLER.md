# Installation

## 1. Before you start

Use a new resource name and unused inbox subdomain. Keep existing mailbox resources separate; the installer rejects names already in use.

Create or review your Cloudflare Zero Trust organization and identity provider in the dashboard. Use an independent recovery/login email with MFA. The wizard does not change account billing, organization-wide login settings or identity providers.

Email Routing must be enabled on each zone before connecting receiving rules. If it is not, review the existing mail service and MX records in the Cloudflare dashboard first.

For a forwarding safety copy, verify an independent destination in Cloudflare Email Routing before entering it in setup.

## 2. Start the installer

```sh
npm ci
npm run setup
# Optional: npm run setup -- --port 8789
```

Open the full `http://127.0.0.1:…/#key=…` URL printed in the terminal. The random launch key authorizes setup API calls; it is not a Cloudflare credential. The page holds it in memory and removes it from the URL. Reopen the full launch URL after reloading.

The server listens on IPv4 loopback and checks Host, Origin, fetch metadata, JSON body limits and the launch key. It allows no cross-origin API access and loads no third-party assets. Do not expose or tunnel the setup port.

Anyone controlling your machine or its browser can still access your setup session. Stop the installer after use.

### OAuth

Choose **Sign in with Cloudflare OAuth**, then open the displayed Cloudflare approval link. Wrangler handles PKCE, state, callback and refresh. The callback uses Wrangler's localhost port 8976; keep it available. In WSL, both the setup URL and callback must be reachable through local port forwarding. For a remote/headless machine, prefer an API token rather than exposing these ports.

Credentials are stored under the private state's isolated `cloudflare-auth` XDG configuration directory. The normal system Wrangler login is not replaced. **Use saved setup OAuth login** reconnects to that isolated store.

Requested scopes cover account/user read, Workers/scripts/routes write, D1 write, zone read, Queues write, Email Routing write and Email Sending write. R2 management uses Workers authorization. Wrangler also requests offline access to refresh the login. No billing scope is requested.

Wrangler OAuth does not grant Access-app creation permissions. Configure Access in the dashboard and supply the team URL/AUD, or use a scoped API token. Keep the Worker's authentication checks enabled.

### API token

Create a custom, narrowly scoped token in the Cloudflare dashboard. Restrict it to the intended account and zones. Current permission labels may vary:

| Scope | Permission used |
| --- | --- |
| Account | Account Settings: Read (account discovery/validation) |
| Account | Workers Scripts: Edit |
| Account | Workers R2 Storage: Edit |
| Account | D1: Edit |
| Account | Queues: Edit |
| Account | Email Routing Addresses: Read (verified safety-copy check) |
| Account/zone, as shown | Email Sending: Read (only for the separate enable-sending check) |
| Zone | Zone: Read |
| Zone | Workers Routes: Edit (custom hostname) |
| Zone | Email Routing Rules: Edit (only for explicit receiving cutover) |
| Optional account | Access: Organizations: Read and Access: Apps and Policies: Edit |

Product availability and permission labels can vary by account. Use scoped tokens rather than a global API key, set an expiration and revoke the token when no longer needed.

Paste the token into the password field. It is sent only to the local setup process, held in memory and passed to the Cloudflare API/CLI. It is not saved to disk or browser storage. Raw CLI output is discarded; Wrangler on-disk logs and telemetry are disabled for installer subprocesses.

## 3. Configure Access before deploying

In **Zero Trust → Access → Applications**, create a **Self-hosted** application:

- Domain: the exact inbox hostname, covering all paths.
- One Allow policy with Include → Emails → your exact owner login email.
- No Everyone, email-domain includes, Bypass, public service-token policy or public path override.
- Use a 24-hour application session on a trusted personal device, and your existing identity provider or One-time PIN. Set the owner policy's session duration to 24 hours or **Same as application session timeout**. Prefer a shorter session on shared devices.

Copy the Access team URL (`https://your-team.cloudflareaccess.com`) and application's AUD tag into the wizard.

Alternatively, an API token with Access permissions can create this application. The wizard creates and checks one exact-email policy; it refuses overlapping applications. Complete your Zero Trust organization and login-provider setup first.

The Worker also checks owner identity and a signed Access JWT. Test the dashboard policy and login after deployment, even if the team URL and AUD are set correctly.

### Change an existing 8-hour session to 24 hours

Updating the source does not change an existing Cloudflare Access application.
In **Zero Trust → Access controls → Applications**, edit only the inbox app:

1. Set its **Session Duration** to **24 hours** and save.
2. Edit its owner-only Allow policy. Set **Session Duration** to **24 hours** or
   **Same as application session timeout**; a policy-specific 8-hour value
   otherwise takes precedence.
3. Sign out and sign back in to obtain a new token. A previously issued token
   keeps its original expiration.

Keep the exact-email rule, JWT expiry checks, MFA and logout controls.
Longer sessions increase the exposure window of a stolen cookie. The installer
does not change organization-wide, identity-provider or Cloudflare One Client
settings; those may independently require earlier reauthentication. See
[Cloudflare session management](https://developers.cloudflare.com/cloudflare-one/access-controls/access-settings/session-management/).

## 4. Preview, provision and deploy

Enter a fresh instance name, account ID, unused hostname, independent owner login and exact owned mailbox addresses. The automated flow supports mailbox addresses at Cloudflare zone apexes across multiple domains. More complex mail subdomain arrangements require manual configuration.

The preview makes no changes. To install, enter `INSTALL your-instance-name` and acknowledge the Access settings and costs.

Setup then:

1. Creates/checks the owner-only Access app if requested.
2. Creates D1, a dedicated R2 bucket with its managed public URL disabled, and main/dead-letter queues.
3. Writes an external private Wrangler configuration with absolute source/build/migration paths.
4. Applies repository D1 migrations, builds the UI and deploys the Worker.
5. Attaches the inbox hostname with existing-origin and existing-DNS overrides disabled.

Generated configurations use `routes: []`; hostname attachment is a separate API call. This avoids Wrangler's non-interactive custom-domain flow, which can replace DNS automatically.

Sending and receiving cutover remain separate. No MX or sender DNS is edited.

### Failure and resume

Successful steps are recorded in:

```text
<private-state>/instances/<instance-name>/installation.json
<private-state>/instances/<instance-name>/wrangler.jsonc
```

Reconnect authentication, choose **Resume a saved installation** and preview the original settings. Created resources are retained after failure. If an interruption occurred before a resource was journaled, setup reports a conflict. Compare the journal with the dashboard before changing that resource.

Completed instances cannot be reinstalled through this flow. Use the receiving/sending steps or maintenance commands for later changes.

Provisioning uses several API calls, so a failed step can leave partial state. Avoid concurrent deployment or routing edits during setup.

## 5. Connect receiving addresses

1. Sign in to the deployed hostname as the owner.
2. In another session, verify that another identity cannot open the inbox, API, original mail or attachments.
3. Select one test alias you own. It must already be in the installed mailbox allowlist.
4. Inspect the exact changes, then type `CONNECT your-instance-name`.
5. Send external text, HTML, Unicode, reply and attachment tests. Verify inbox storage and any forwarding copy.
6. Only then repeat for the other approved aliases.

The wizard can create exact-address rules or replace a simple, enabled API-managed forward to the same verified safety-copy destination you configured. It refuses rules for other workers, drop actions, compound rules, duplicates and unrelated destinations.

Before editing, it checks anonymous access, compares the complete rule/catch-all state with the preview and writes a private snapshot. Afterwards it verifies the selected rules and that unrelated/catch-all rules are unchanged. It cannot prevent another administrator racing changes between API calls.

### Receiving rollback

Use the private `routing-before-*.json` snapshot. In the dashboard, restore the selected rules' original actions or remove the specific new aliases created by that operation. Partial operations record each changed rule ID. Leave the rest of the zone and stored mail unchanged.

Forwarding is a safety copy, not a guarantee against provider outages, failures or Gmail deduplication. Monitor mail processing.

## 6. Enable sending

Cloudflare Email Sending is beta, transactional-only and subject to plan/quota/availability restrictions. Confirm intended use with Cloudflare first. Arbitrary-recipient sending requires a supported paid plan.

In Cloudflare Email Service:

1. Onboard each exact sending domain.
2. Inspect SPF, DKIM, bounce-domain MX and DMARC changes.
3. Check the impact on existing senders before changing DMARC or other shared records.
4. Disable **Email preview** if you do not want additional sent-content previews.
5. Check quotas and provider status.

In the wizard, acknowledge these requirements and type `ENABLE SENDING your-instance-name`. It checks enabled sender domains with previews off, backs up the private config, adds the sender allowlist and deploys. Domain onboarding and DNS changes remain dashboard steps.

Send one small message to your independent inbox first. Check acceptance, delivery, spam placement, authentication headers, replies and bounces. An uncertain send is marked `send_unknown` and must not be blindly resent.

To disable sending, set `vars.SENDING_ENABLED` to `"false"` in the external config and redeploy. Do not remove stored mail.

## Manual installation and maintenance

Copy `wrangler.example.jsonc` into a private directory outside the checkout. Replace example values and use absolute paths for `main`, assets, schema and migrations. Create dedicated D1/R2/Queues resources, keep R2 public URLs/domains off, and configure owner-only Access as above.

```sh
npx wrangler login
npm run build
npx wrangler d1 migrations apply MAIL_DB --remote --config /path/to/private/wrangler.jsonc
npx wrangler deploy --config /path/to/private/wrangler.jsonc
```

Keep `routes: []` and attach the unused custom hostname in the dashboard without replacing existing records. Start receiving/sending only after the checks above. For outbound sending, add:

```json
"send_email": [{ "name": "EMAIL", "allowed_sender_addresses": ["me@example.com"] }]
```

Keep this allowlist synchronized with `MAILBOX_ADDRESSES`.

Installer deployments support `npm run deploy`, `npm run db:remote`, and `npm run configure:access -- --team https://your-team.cloudflareaccess.com --aud YOUR_APPLICATION_AUD`. These read the external active configuration. Set `EMAILFLARE_INSTANCE` to select another installed instance.

If you move the source checkout, update the private configuration's absolute source, build, schema and migration paths before deploying. Back up private state separately; never commit it.

### Run the checks

```sh
npm ci
npm run check
npx playwright install chromium
npm run test:browser
npm run scan:public
npm audit
```

Installer tests use mocked Cloudflare APIs/CLI commands and synthetic local accounts. They do not provision real resources or send mail. Complete live login, DNS, routing, forwarding, sending, attachment and backup/restore verification on every new account before relying on it.
