# Contributing

Flaremail is a single-user mailbox. Please discuss large architecture, provider
or authorization changes before opening a PR.

No license has been selected yet. Public-source publication and open-source
licensing are different decisions; do not assume a license or submit
third-party code without clear permission and attribution.

## Pull requests and approval

- Work in a fork or feature branch and open a pull request against `main`.
- Every file is owned by `@unknownhad` in `.github/CODEOWNERS`.
- Passing tests is necessary, but not permission to merge. The owner's approval
  must apply to the latest changes; new commits dismiss earlier approvals.
- Do not request write access or bypasses for bots. Dependency updates are
  ordinary pull requests and are not auto-merged.
- The owner cannot approve their own pull request in GitHub. The release
  policy permits only that owner's account to bypass the *review* rule through
  a pull request; it does not bypass required CI, force-push or deletion rules.

These are enforced only after the corresponding GitHub rulesets are active.
Local hooks and CODEOWNERS alone cannot prevent a push. See
[release readiness](docs/RELEASING.md) for the current blockers and verification.

## Local checks

Use Node.js 24+ and a clean `npm ci`, then run:

```sh
npm run check
npm run test:browser
npm run scan:public
npm run scan:history
npm audit
```

Browser tests require Chromium (`npx playwright install chromium`); on Windows
they use Microsoft Edge. Tests use local resources, synthetic messages and
mock providers. Do not deploy or connect live mail to reproduce an issue.

## Privacy and security

Never commit configuration, tokens, real mail, attachments, account IDs,
private logs, installation journals or production screenshots. Use reserved
example domains. Review staged content and history, not only working files.
Use GitHub's private/noreply commit email if you do not want a personal email
published in history.

Keep the owner-only authentication, origin checks, HTML isolation and bounded
MIME parsing intact. Add regression tests for changes. Report vulnerabilities
privately as described in [SECURITY.md](SECURITY.md), not in public issues.
