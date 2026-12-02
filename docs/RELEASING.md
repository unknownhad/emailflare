# Maintainer notes

## Repository protections

`.github/CODEOWNERS` assigns every file to the repository owner.
`.github/rulesets.json` contains three policies:

1. **Main safety:** the `verify` status check must come from GitHub Actions and
   pass against the latest base branch; no force pushes, main deletion or merge
   commits. Nobody, including the owner, bypasses this ruleset.
2. **Owner approval:** pull requests need code-owner approval, latest-push
   approval and resolved conversations. Changes dismiss stale approvals.
   Only the owner's exact GitHub user ID can
   bypass the review rules, **through a PR only**, since GitHub does not permit
   self-approval. There is no role-wide, app or deploy-key bypass.
3. **Release tags:** only the owner can create, change or delete `v*` tags.
   Treat published tags as immutable even though the owner retains recovery
   authority.

Visitors can fork the source and open PRs, not push to this repository. Only
the owner should have write access. Actions allow only the reviewed checkout
and setup-node SHAs, with read-only tokens and bot review approval disabled.
Keep auto-merge off. Account administrators can change these
settings, so protect the owner account with a passkey or MFA.

The verifier rejects extra writers, deploy keys and pending invitations.
GitHub did not persist the per-user review-dismissal option for this personal
repository, so that option is not listed as an enforced rule.

## Configure and verify

Use an authenticated GitHub CLI with repository administration permission.
Replace `OWNER/REPOSITORY` with the intended personal repository:

```sh
npm run repo:check -- --repo OWNER/REPOSITORY
npm run repo:protect -- --repo OWNER/REPOSITORY
npm run repo:check -- --repo OWNER/REPOSITORY
```

`repo:check` reads back remote settings and fails if required controls are
missing. Files in `.github/` do not enforce protections by themselves.
`repo:protect` applies the policy and verifies the result. It does not change
visibility, collaborators, Git history or Cloudflare resources.

The public-repository policy also requires approval before workflows from
external contributors run, private vulnerability reporting, secret scanning
and secret push protection. GitHub Free supports rulesets on public repos;
private repos need a supported paid plan.

## Release checklist

- [ ] Choose a license and review dependency/asset attribution before calling
  a release open source.
  Add the approved `LICENSE` (and `NOTICE` if needed), then update package
  metadata. No license is selected automatically.
- [ ] Review the complete diff, staged objects, reachable Git history,
  author/committer metadata and image contents for private data.
- [ ] Run `npm ci`, `npm run check`, `npm run test:browser`, `npm audit`,
  `npm run scan:public`, `npm run scan:public -- --staged` and
  `npm run scan:history`. Pattern scanning is not a complete secret detector.
  In PR CI, the history scanner verifies the temporary merge's checkout SHA,
  parents, message and GitHub committer before normalizing only its generated
  attribution emails. All source commits and trees remain scanned; real branch
  commits and push jobs receive no such exception.
- [ ] Use a GitHub private/noreply email for local commits **and GitHub squash
  merges**. Check **Settings → Emails → Keep my email addresses private** before
  merging; a safe PR author address does not guarantee safe squash metadata.
  Public GitHub system/bot attribution is recognized, but personal author emails
  in real commits still block release. A metadata rewrite changes commit IDs and
  invalidates old commit signatures; obtain approval and keep a private recovery
  backup. Rewritten branches do not prove GitHub's cached commits or PR refs
  have been purged; check those separately before publishing private history.
- [ ] Review the source-only `npm run export:template` output. It contains
  neither Git history nor configuration/mail/backups and publishes nothing.
- [ ] Require a passing `verify` check for the latest changes and keep
  CODEOWNERS on `main`.
- [ ] Activate and verify rulesets. Confirm no unexpected collaborators,
  invitations, deploy keys, GitHub Apps, Actions secrets or write tokens.
- [ ] Use MFA/passkeys on the owner account. Check recovery methods and
  account-authorized applications; repository settings cannot verify these.
- [ ] Enable and test private reporting; enable secret scanning/push
  protection and external-contributor workflow approval.
- [ ] Inspect a fork PR before approving its workflow run. Approval to run
  code is not approval to merge. CI has no production credentials or deploy
  job, does not use `pull_request_target`, and does not publish mail artifacts.
- [ ] Obtain explicit owner approval for changing visibility and publishing a
  tag/release. Re-run `repo:check` after every safeguard change.

The app is a single-user beta. Calendar, calls, Google adapters and shared
hosting are not implemented. Test installation, login, delivery and D1/R2
restoration separately from the mocked CI tests.

## Temporary development dependency override

The pinned Miniflare versions used by Wrangler and the Worker test plugin
require an older `ws` with
[GHSA-37g9-w4hg-h9qr](https://github.com/advisories/GHSA-37g9-w4hg-h9qr).
`package.json` overrides only Miniflare's `ws` to the patched `8.23.1`; this
does not change the deployed mailbox runtime. Remove the override after the
pinned upstream tools supply a patched version and the full checks pass.
Do not use `npm audit fix --force` to replace the Worker test plugin with an
incompatible version.
