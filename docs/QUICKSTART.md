# Quick setup

You need Node.js 24+, a Cloudflare DNS-managed domain, Workers/D1/R2/Queues, and a Zero Trust organization with a login provider or One-time PIN. Use a recovery/login address outside the domain you are hosting. Cloudflare usage can incur charges.

The screenshots use example data in a local fixture. They show Flaremail's installer, not a live Cloudflare account. No token shown in these examples is usable.

## 1. Start setup and connect Cloudflare

Open a terminal in the project directory:

```sh
npm ci
npm run setup
```

Open the full localhost launch URL printed in the terminal, including its temporary `#key=…` fragment. Choose **Sign in with Cloudflare OAuth**, or expand **Or use a scoped API token**. Token permissions are listed in [the full installation guide](INSTALLER.md#api-token).

Keep this port local. If you reload the page, reopen the original launch URL.

![Cloudflare OAuth and API-token options in the local installer](screenshots/setup-01-connect.png)

## 2. Configure the mailbox and Access

Load your Cloudflare account and enter:

- A new instance name, such as `emailflare-personal`, and an unused hostname such as `inbox.example.com`.
- An independent owner login, such as `owner@example.net`.
- The exact addresses you own, such as `me@example.com` and `support@example.com`. Add addresses from other owned Cloudflare zones here too.
- An optional, already verified forwarding destination if you want a safety copy.

In **Zero Trust → Access → Applications**, create a Self-hosted app for the entire inbox hostname. Give it one Allow policy containing only your exact owner email, with no Everyone, domain-wide include or Bypass rule. Copy its team URL and AUD tag into the installer.

Use a **24-hour** application session and a policy session that inherits it (or
is also 24 hours) on trusted personal devices. Existing 8-hour apps need a
[separate dashboard update](INSTALLER.md#change-an-existing-8-hour-session-to-24-hours);
updating the code does not lengthen an already-issued token.

OAuth users must configure Access in the dashboard. API-token users with Access permissions can select the create-app option instead. See [Access setup](INSTALLER.md#3-configure-access-before-deploying) for details.

![Example instance, addresses and owner-only Access settings](screenshots/setup-02-settings.png)

## 3. Review and deploy

Click **Preview installation**. Check the hostname, resource names and costs. Enter `INSTALL your-instance-name`, acknowledge the Access settings, then choose **Provision & deploy**.

Setup creates a dedicated Worker, database, private bucket and queues. It does not replace existing MX records or connect receiving aliases yet. Keep the instance name and private configuration directory printed in the result.

If a step fails, keep the saved journal and use **Resume a saved installation** with the same settings. Do not delete existing resources just to clear a conflict.

![Resource preview and explicit installation confirmation](screenshots/setup-03-review.png)

## 4. Test login, connect an address and enable sending

1. Open the deployed inbox. Check that the owner can sign in and another identity cannot.
2. Ensure Email Routing is enabled on the zone after reviewing existing MX records. In the installer, select one configured test alias, preview the receiving-rule changes, and type `CONNECT your-instance-name`.
3. Send test mail from an independent inbox. Check that the message is stored, attachments download, and the forwarding copy arrives if configured. Only then connect the remaining aliases.
4. **Optional sending:** confirm Cloudflare permits your use, onboard each sending domain, review SPF/DKIM/bounce MX/DMARC, and disable Email preview. In the installer, acknowledge these checks and type `ENABLE SENDING your-instance-name`. Test a small message to your independent inbox.

Cloudflare Email Sending is beta and documented as transactional-only; marketing is prohibited. Sending to arbitrary recipients requires a supported paid plan and quota. Leave sending disabled if you only need to receive mail.

![Login checks, selected receiving aliases and the separate sending step](screenshots/setup-04-verify.png)

Stop the installer when finished. The mailbox continues running on Cloudflare.

### Choose the setup for your use

| Use case | Settings |
| --- | --- |
| One domain, several aliases | List each exact address; connect one test alias before the others. |
| Several domains | List addresses from each owned Cloudflare zone; enable receiving and onboard sending separately for each domain. |
| Keep existing forwarding | Set a verified safety-copy destination first. Preview only the aliases you intend to migrate; leave family/catch-all rules alone. |
| Receive-only mailbox | Finish login and receiving setup; leave sending disabled. |

Private configuration and backups live outside the checkout. Never upload that directory or screenshots of your real token/account settings. For troubleshooting and rollback, use [INSTALLER.md](INSTALLER.md).

## 5. Use the mailbox safely

Flaremail is currently for one owner and domains that owner controls. Opening
a message marks it read. Use the address filter, folders and owner-configured
sender/subject spam rules to organize mail; source-IP rules require trusted
runtime metadata and never trust a `Received` header.

Email HTML is sandboxed. Bounded attached images can appear automatically;
external images require a per-message **Load external images** decision and
can reveal IP/open information. Review downloads and unsubscribe links
manually. Do not use this project for multi-user
hosting, bulk or marketing mail, end-to-end encrypted communication, malware
scanning, guaranteed delivery or regulated retention without a separately
tested backup and recovery plan.

See the full [usage and safety guide](USAGE.md) before connecting important
addresses.
