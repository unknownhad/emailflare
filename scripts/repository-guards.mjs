import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
export const repositorySettings = {
  allow_auto_merge: false, allow_merge_commit: false, allow_rebase_merge: false,
  allow_squash_merge: true, delete_branch_on_merge: true,
};
export const workflowSettings = { default_workflow_permissions: "read", can_approve_pull_request_reviews: false };

export function github(path, method = "GET", body) {
  const args = ["api", path, "--method", method, "-H", "Accept: application/vnd.github+json", "-H", "X-GitHub-Api-Version: 2026-03-10"];
  if (body !== undefined) args.push("--input", "-");
  const result = spawnSync("gh", args, {
    input: body === undefined ? undefined : JSON.stringify(body), encoding: "utf8",
    windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024,
  });
  let data;
  try { data = result.stdout?.trim() ? JSON.parse(result.stdout) : undefined; } catch { /* Do not print raw CLI output. */ }
  if (result.status !== 0) throw new Error(data?.message || "GitHub API request failed. Check gh authentication and repository permissions.");
  return data;
}

export async function loadPolicy(directory = root) {
  const owners = (await readFile(join(directory, ".github", "CODEOWNERS"), "utf8"))
    .split(/\r?\n/).map((line) => line.trim()).filter((line) => line && !line.startsWith("#"));
  const match = owners.length === 1 && /^\*\s+@([a-zA-Z0-9-]+)$/.exec(owners[0]);
  if (!match) throw new Error("CODEOWNERS must name exactly one owner for all files, with no overrides.");
  const templates = JSON.parse(await readFile(join(directory, ".github", "rulesets.json"), "utf8"));
  const workflow = await readFile(join(directory, ".github", "workflows", "check.yml"), "utf8");
  const actions = [...workflow.matchAll(/uses:\s+(\S+)/g)].map((entry) => entry[1]).sort();
  if (actions.length !== 2 || new Set(actions).size !== 2 ||
    actions.some((action) => !/^actions\/(?:checkout|setup-node)@[a-f0-9]{40}$/.test(action))) {
    throw new Error("The reviewed workflow must use only SHA-pinned checkout and setup-node actions.");
  }
  return {
    owner: match[1], templates,
    allowedActions: { github_owned_allowed: false, verified_allowed: false, patterns_allowed: actions },
  };
}

export function materializeRulesets(templates, ownerId) {
  if (!Number.isSafeInteger(ownerId) || ownerId <= 0) throw new Error("Invalid repository owner ID.");
  return templates.map((template) => {
    const result = structuredClone(template);
    for (const actor of result.bypass_actors) {
      if (actor.actor_type !== "User" || actor.actor_id !== 0) throw new Error("Unexpected bypass actor in release policy.");
      actor.actor_id = ownerId;
    }
    return result;
  });
}

function contains(actual, expected) {
  if (Array.isArray(expected)) return isDeepStrictEqual(actual, expected);
  if (expected && typeof expected === "object") {
    return actual && Object.entries(expected).every(([key, value]) => contains(actual[key], value));
  }
  return actual === expected;
}

export function rulesetMatches(actual, expected) {
  return actual && ["name", "target", "enforcement", "conditions", "bypass_actors"].every((key) => contains(actual[key], expected[key])) &&
    expected.rules.every((rule) => actual.rules?.some((entry) => entry.type === rule.type && contains(entry, rule)));
}

export async function configureRepository(repo, { apply = false, client = github, directory = root } = {}) {
  if (!/^[a-zA-Z0-9-]+\/[a-zA-Z0-9_.-]+$/.test(repo)) throw new Error("Use --repo OWNER/REPOSITORY.");
  const policy = await loadPolicy(directory);
  const base = `repos/${repo}`;
  const metadata = await client(base);
  if (metadata.owner.type !== "User" || metadata.owner.login.toLowerCase() !== policy.owner.toLowerCase() ||
    metadata.default_branch !== "main" || !metadata.permissions?.admin) {
    throw new Error("This policy requires a personal repository, main as default, admin access and CODEOWNERS matching its owner.");
  }
  const expected = materializeRulesets(policy.templates, metadata.owner.id);
  const problems = [];
  const attempt = async (label, callback) => {
    try { await callback(); return true; } catch (error) { problems.push(`${label}: ${error.message}`); return false; }
  };
  if (apply) {
    // Intentionally no visibility changes, Git writes, collaborator changes,
    // paid-feature activation, deployment or Cloudflare access in this script.
    await client(base, "PATCH", repositorySettings);
    await client(`${base}/actions/permissions/workflow`, "PUT", workflowSettings);
    await client(`${base}/actions/permissions`, "PUT", {
      enabled: true, allowed_actions: "selected", sha_pinning_required: true,
    });
    await client(`${base}/actions/permissions/selected-actions`, "PUT", policy.allowedActions);
    await client(`${base}/vulnerability-alerts`, "PUT");
    await client(`${base}/automated-security-fixes`, "PUT");
  }
  const current = await client(base);
  if (!contains(current, repositorySettings)) problems.push("Repository merge settings do not match the release policy.");
  await attempt("Write access", async () => {
    const collaborators = await client(`${base}/collaborators?affiliation=all&per_page=100`);
    if (collaborators.length >= 100) throw new Error("Too many collaborators for bounded verification.");
    const writers = collaborators.filter((entry) => entry.permissions?.push || entry.permissions?.admin || entry.permissions?.maintain);
    if (writers.length !== 1 || writers[0].login.toLowerCase() !== policy.owner.toLowerCase()) {
      throw new Error("Only the repository owner may have collaborator write access.");
    }
    if ((await client(`${base}/keys?per_page=100`)).length) throw new Error("Deploy keys are not allowed.");
    if ((await client(`${base}/invitations?per_page=100`)).length) throw new Error("Pending invitations need owner review.");
  });
  await attempt("Actions permissions", async () => {
    if (!contains(await client(`${base}/actions/permissions/workflow`), workflowSettings)) throw new Error("Tokens must be read-only and unable to approve pull requests.");
    const actions = await client(`${base}/actions/permissions`);
    if (!actions.sha_pinning_required || actions.allowed_actions !== "selected") {
      throw new Error("Actions must use full SHAs and the reviewed allowlist.");
    }
    const allowed = await client(`${base}/actions/permissions/selected-actions`);
    if (allowed.github_owned_allowed !== false || allowed.verified_allowed !== false ||
      !isDeepStrictEqual([...(allowed.patterns_allowed || [])].sort(), policy.allowedActions.patterns_allowed)) {
      throw new Error("Only the reviewed checkout and setup-node SHAs may run.");
    }
  });
  await attempt("Dependency alerts", () => client(`${base}/vulnerability-alerts`));
  await attempt("Security update PRs", async () => {
    const state = await client(`${base}/automated-security-fixes`);
    if (!state.enabled || state.paused) throw new Error("Automatic security-update pull requests must be enabled and unpaused.");
  });
  let filesReady = true;
  for (const path of ["CODEOWNERS", "workflows/check.yml", "dependabot.yml"]) {
    const ready = await attempt(`Release file on main (.github/${path})`, async () => {
      const file = await client(`${base}/contents/.github/${path}?ref=main`);
      const published = Buffer.from(file.content, "base64").toString("utf8");
      if (published !== await readFile(join(directory, ".github", path), "utf8")) throw new Error("The reviewed local file is not yet on main.");
    });
    filesReady = filesReady && ready;
  }
  await attempt("Branch and tag rulesets", async () => {
    const existing = await client(`${base}/rulesets?per_page=100&includes_parents=false`);
    if (existing.length >= 100) throw new Error("Too many rulesets for bounded verification. Review them manually.");
    if (apply && !filesReady) throw new Error("Merge the reviewed release files to main before activating the policy.");
    for (const wanted of expected) {
      let found = existing.find((entry) => entry.name === wanted.name);
      if (apply) {
        found = await client(found ? `${base}/rulesets/${found.id}` : `${base}/rulesets`, found ? "PUT" : "POST", wanted);
      }
      if (!found) throw new Error(`Missing ${wanted.name}.`);
      const actual = await client(`${base}/rulesets/${found.id}`);
      if (!rulesetMatches(actual, wanted)) throw new Error(`${wanted.name} is not enforced as configured.`);
    }
  });
  if (metadata.visibility === "public") {
    await attempt("External contributor workflow approval", async () => {
      const path = `${base}/actions/permissions/fork-pr-contributor-approval`;
      if (apply) await client(path, "PUT", { approval_policy: "all_external_contributors" });
      if ((await client(path)).approval_policy !== "all_external_contributors") throw new Error("All external contributors must require workflow approval.");
    });
    await attempt("Private vulnerability reporting", async () => {
      const path = `${base}/private-vulnerability-reporting`;
      if (apply) await client(path, "PUT");
      if (!(await client(path)).enabled) throw new Error("Private reporting is not enabled.");
    });
    await attempt("Secret scanning and push protection", async () => {
      if (apply) await client(base, "PATCH", { security_and_analysis: {
        secret_scanning: { status: "enabled" }, secret_scanning_push_protection: { status: "enabled" },
      } });
      const analysis = (await client(base)).security_and_analysis;
      if (analysis?.secret_scanning?.status !== "enabled" || analysis?.secret_scanning_push_protection?.status !== "enabled") {
        throw new Error("Enable secret scanning and secret push protection.");
      }
    });
  } else {
    problems.push("Repository remains private. Public-only fork approval, private reporting and free secret scanning must be configured and verified at publication.");
  }
  return { repo, visibility: metadata.visibility, applied: apply, problems };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const args = process.argv.slice(2);
    const index = args.indexOf("--repo");
    if (index < 0 || !args[index + 1] || args.some((arg, i) => arg !== "--apply" && i !== index && i !== index + 1)) {
      throw new Error("Usage: node scripts/repository-guards.mjs --repo OWNER/REPOSITORY [--apply]");
    }
    const result = await configureRepository(args[index + 1], { apply: args.includes("--apply") });
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.problems.length ? 1 : 0;
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
