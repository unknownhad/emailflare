import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { configureRepository, loadPolicy, materializeRulesets, repositorySettings, rulesetMatches, workflowSettings } from "../scripts/repository-guards.mjs";
import { inspectCommit, inspectText } from "../scripts/scan-public.mjs";

const root = resolve(import.meta.dirname, "..");
const policy = await loadPolicy(root);
const expected = materializeRulesets(policy.templates, 12345);

async function fakeRepository(visibility = "public") {
  const calls = [];
  const files = new Map(await Promise.all(["CODEOWNERS", "workflows/check.yml", "dependabot.yml"].map(async (path) => [
    `/contents/.github/${path}?ref=main`, (await readFile(resolve(root, ".github", path))).toString("base64"),
  ])));
  const state = {
    repository: {
      owner: { login: policy.owner, id: 12345, type: "User" }, default_branch: "main",
      visibility, permissions: { admin: true }, ...repositorySettings,
      security_and_analysis: { secret_scanning: { status: "enabled" }, secret_scanning_push_protection: { status: "enabled" } },
    },
    rulesets: expected.map((ruleset, index) => ({ ...structuredClone(ruleset), id: index + 1 })),
    workflow: { ...workflowSettings },
    actions: { enabled: true, allowed_actions: "selected", sha_pinning_required: true },
    selectedActions: structuredClone(policy.allowedActions),
    collaborators: [{ login: policy.owner, permissions: { admin: true, push: true } }],
    keys: [], invitations: [],
    forkApproval: { approval_policy: "all_external_contributors" },
    reporting: { enabled: true }, securityFixes: { enabled: true, paused: false },
  };
  const client = async (path, method = "GET", body) => {
    calls.push({ path, method, body: structuredClone(body) });
    const suffix = path.replace("repos/example/repository", "");
    if (suffix === "") {
      if (method === "PATCH") Object.assign(state.repository, body);
      return structuredClone(state.repository);
    }
    const access = {
      "/collaborators?affiliation=all&per_page=100": "collaborators",
      "/keys?per_page=100": "keys", "/invitations?per_page=100": "invitations",
    };
    if (access[suffix]) {
      assert.equal(method, "GET", "Repository guards must not grant or remove access.");
      return structuredClone(state[access[suffix]]);
    }
    const config = {
      "/actions/permissions/workflow": "workflow", "/actions/permissions": "actions",
      "/actions/permissions/selected-actions": "selectedActions",
      "/actions/permissions/fork-pr-contributor-approval": "forkApproval",
      "/private-vulnerability-reporting": "reporting", "/automated-security-fixes": "securityFixes",
    };
    if (config[suffix]) {
      const key = config[suffix];
      if (method === "PUT") Object.assign(state[key], body || { enabled: true });
      return structuredClone(state[key]);
    }
    if (suffix === "/vulnerability-alerts") return undefined;
    if (files.has(suffix)) return { content: files.get(suffix) };
    if (suffix === "/rulesets?per_page=100&includes_parents=false") return state.rulesets.map(({ id, name }) => ({ id, name }));
    if (suffix === "/rulesets" && method === "POST") {
      const rule = { ...structuredClone(body), id: state.rulesets.length + 1 };
      state.rulesets.push(rule);
      return structuredClone(rule);
    }
    if (/^\/rulesets\/\d+$/.test(suffix)) {
      const rule = state.rulesets.find((entry) => entry.id === Number(suffix.split("/")[2]));
      if (method === "PUT") Object.assign(rule, structuredClone(body));
      return structuredClone(rule);
    }
    throw new Error(`Unexpected mocked endpoint: ${method} ${suffix}`);
  };
  return { client, state, calls };
}

test("every file has exactly one code owner and no approval overrides", () => {
  assert.match(policy.owner, /^[a-zA-Z0-9-]+$/);
  assert.equal(policy.templates.length, 3);
});

test("main safety cannot be bypassed, including by the owner", () => {
  const safety = expected.find((rule) => rule.name.endsWith("main safety"));
  assert.deepEqual(safety.bypass_actors, []);
  assert.deepEqual(safety.conditions.ref_name, { include: ["refs/heads/main"], exclude: [] });
  for (const type of ["deletion", "non_fast_forward", "required_linear_history"]) {
    assert.ok(safety.rules.some((rule) => rule.type === type));
  }
  assert.deepEqual(safety.rules.find((rule) => rule.type === "required_status_checks").parameters, {
    strict_required_status_checks_policy: true, do_not_enforce_on_create: false,
    required_status_checks: [{ context: "verify", integration_id: 15368 }],
  });
});

test("only the exact owner can bypass PR review, and never via direct push", () => {
  const approval = expected.find((rule) => rule.name.endsWith("owner approval"));
  assert.deepEqual(approval.bypass_actors, [{ actor_id: 12345, actor_type: "User", bypass_mode: "pull_request" }]);
  const parameters = approval.rules[0].parameters;
  assert.equal(parameters.required_approving_review_count, 1);
  for (const key of ["require_code_owner_review", "require_last_push_approval", "dismiss_stale_reviews_on_push", "required_review_thread_resolution"]) {
    assert.equal(parameters[key], true);
  }
  assert.equal(Object.hasOwn(parameters, "dismissal_restriction"), false);
  assert.deepEqual(parameters.allowed_merge_methods, ["squash"]);
  assert.equal(approval.rules.some((rule) => rule.type === "required_status_checks"), false);
});

test("release tags are restricted to the owner's exact account", () => {
  const tags = expected.find((rule) => rule.target === "tag");
  assert.deepEqual(tags.conditions.ref_name.include, ["refs/tags/v*"]);
  assert.deepEqual(tags.bypass_actors, [{ actor_id: 12345, actor_type: "User", bypass_mode: "always" }]);
  assert.ok(["creation", "update", "deletion", "non_fast_forward"].every((type) => tags.rules.some((rule) => rule.type === type)));
  assert.equal(Object.hasOwn(tags.rules.find((rule) => rule.type === "update"), "parameters"), false);
  assert.throws(() => materializeRulesets(policy.templates, 0));
});

test("verification rejects disabled rules, extra bypass users, relaxed checks and missing code ownership", () => {
  for (const original of expected) {
    assert.equal(rulesetMatches(original, original), true);
    assert.equal(rulesetMatches({ ...original, enforcement: "disabled" }, original), false);
    assert.equal(rulesetMatches({ ...original, bypass_actors: [...original.bypass_actors, { actor_id: 999, actor_type: "User", bypass_mode: "always" }] }, original), false);
  }
  const approval = structuredClone(expected[1]);
  approval.rules[0].parameters.require_code_owner_review = false;
  assert.equal(rulesetMatches(approval, expected[1]), false);
  const safety = structuredClone(expected[0]);
  safety.rules.find((rule) => rule.type === "required_status_checks").parameters.strict_required_status_checks_policy = false;
  assert.equal(rulesetMatches(safety, expected[0]), false);
});

test("repo check is read-only and verifies all public safeguards", async () => {
  const fake = await fakeRepository();
  const result = await configureRepository("example/repository", { client: fake.client });
  assert.deepEqual(result.problems, []);
  assert.equal(fake.calls.every((call) => call.method === "GET"), true);
});

test("repo check rejects unreviewed action sources, tags and blanket allowances", async () => {
  const cases = [
    (state) => { state.actions.allowed_actions = "all"; },
    (state) => { state.selectedActions.github_owned_allowed = true; },
    (state) => { state.selectedActions.verified_allowed = true; },
    (state) => { state.selectedActions.patterns_allowed.push("unreviewed/action@main"); },
    (state) => { state.selectedActions.patterns_allowed[0] = "actions/checkout@v7"; },
  ];
  for (const mutate of cases) {
    const fake = await fakeRepository();
    mutate(fake.state);
    const result = await configureRepository("example/repository", { client: fake.client });
    assert.ok(result.problems.some((problem) => problem.startsWith("Actions permissions:")));
    assert.equal(fake.calls.every((call) => call.method === "GET"), true);
  }
});

test("repo check rejects extra writers, deploy keys and pending invitations without changing access", async () => {
  const cases = [
    (state) => { state.collaborators.push({ login: "another-maintainer", permissions: { push: true } }); },
    (state) => { state.keys.push({ id: 1, read_only: false }); },
    (state) => { state.keys.push({ id: 1, read_only: true }); },
    (state) => { state.invitations.push({ id: 1 }); },
  ];
  for (const mutate of cases) {
    const fake = await fakeRepository();
    mutate(fake.state);
    const result = await configureRepository("example/repository", { client: fake.client });
    assert.ok(result.problems.some((problem) => problem.startsWith("Write access:")));
    assert.equal(fake.calls.every((call) => call.method === "GET"), true);
  }
});

test("applying guards is idempotent and never changes visibility or grants access", async () => {
  const fake = await fakeRepository();
  fake.state.rulesets.length = 0;
  for (let run = 0; run < 2; run++) {
    const result = await configureRepository("example/repository", { apply: true, client: fake.client });
    assert.deepEqual(result.problems, []);
    assert.equal(fake.state.rulesets.length, 3);
  }
  for (const call of fake.calls.filter((entry) => entry.method !== "GET")) {
    assert.equal(Object.hasOwn(call.body || {}, "visibility"), false);
    assert.doesNotMatch(call.path, /collaborators|\/keys|cloudflare|deploy|git\/refs/);
    assert.notEqual(call.method, "DELETE");
  }
});

test("private-plan restrictions are reported as blockers rather than silently ignored", async () => {
  const fake = await fakeRepository("private");
  const client = async (path, ...rest) => {
    if (path.includes("/rulesets")) throw new Error("Upgrade to GitHub Pro or make this repository public to enable this feature.");
    return fake.client(path, ...rest);
  };
  const result = await configureRepository("example/repository", { apply: true, client });
  assert.ok(result.problems.some((problem) => problem.includes("Upgrade to GitHub Pro")));
  assert.ok(result.problems.some((problem) => problem.includes("remains private")));
  assert.equal(fake.calls.some((call) => call.path.includes("fork-pr-contributor")), false);
  assert.equal(fake.state.repository.visibility, "private");
});

test("protection activation refuses missing owner files on main", async () => {
  const fake = await fakeRepository();
  const client = (path, ...rest) => {
    if (path.includes("/contents/.github/CODEOWNERS")) throw new Error("Not Found");
    return fake.client(path, ...rest);
  };
  const result = await configureRepository("example/repository", { apply: true, client });
  assert.ok(result.problems.some((problem) => problem.includes("Merge the reviewed release files")));
  assert.equal(fake.calls.some((call) => call.path.includes("/rulesets") && call.method !== "GET"), false);
});

test("configuration refuses a different owner or organization before changing anything", async () => {
  const fake = await fakeRepository();
  fake.state.repository.owner.type = "Organization";
  await assert.rejects(configureRepository("example/repository", { apply: true, client: fake.client }), /personal repository/);
  assert.equal(fake.calls.every((call) => call.method === "GET"), true);
  await assert.rejects(configureRepository("../wrong", { client: fake.client }), /OWNER\/REPOSITORY/);
});

test("CI pins actions, uses unprivileged PRs and runs privacy and browser checks", async () => {
  const workflow = await readFile(resolve(root, ".github/workflows/check.yml"), "utf8");
  const actions = [...workflow.matchAll(/uses:\s+(\S+)/g)].map((match) => match[1]);
  assert.equal(actions.length, 2);
  assert.deepEqual([...actions].sort(), policy.allowedActions.patterns_allowed);
  for (const action of actions) assert.match(action, /^actions\/(?:checkout|setup-node)@[a-f0-9]{40}$/);
  for (const expected of ["contents: read", "persist-credentials: false", "fetch-depth: 0", "name: verify", "npm run scan:public", "npm run scan:history", "npm run check", "npm run test:browser", "npm audit"]) {
    assert.ok(workflow.includes(expected), expected);
  }
  assert.doesNotMatch(workflow, /pull_request_target|secrets\.|write-all|contents:\s*write|npm run deploy|upload-artifact/);
});

test("commit metadata accepts example/noreply attribution but flags personal email and embedded credentials", () => {
  assert.deepEqual(inspectCommit("author Example <author@example.com> 1 +0000\n\nsafe"), []);
  assert.deepEqual(inspectCommit("author Public <12345+maintainer@" + "users.noreply.github.com> 1 +0000\n\nsafe"), []);
  assert.ok(inspectCommit("author Example <owner@" + "real-domain.com> 1 +0000\n").length > 0);
  assert.ok(inspectCommit("author Example <owner@local> 1 +0000\n").length > 0);
  assert.ok(inspectCommit("commit\n\nghp_" + "x".repeat(36)).includes("GitHub credential"));
});

const githubSystemEmail = "noreply@" + "github.com";
const dependabotEmail = "49699333+dependabot[bot]@" + "users.noreply.github.com";

test("public attribution accepts GitHub system and bot noreply metadata", () => {
  for (const role of ["author", "committer", "tagger"]) {
    assert.deepEqual(inspectCommit(`${role} GitHub <${githubSystemEmail}> 1 +0000\n\nsafe`), []);
    assert.deepEqual(inspectCommit(`${role} dependabot[bot] <${dependabotEmail}> 1 +0000\n\nsafe`), []);
  }
});

test("public attribution never exempts personal author emails or bot lookalikes", () => {
  const personal = "owner@" + "real-domain.com";
  const text = `author Owner <${personal}> 1 +0000\ncommitter GitHub <${githubSystemEmail}> 1 +0000\n\nsafe`;
  assert.ok(inspectCommit(text).includes("non-example commit email"));
  assert.ok(inspectCommit(`author GitHub <${personal}> 1 +0000\n\nsafe`).includes("non-example commit email"));
  assert.ok(inspectCommit("author Bot <dependabot[bot]@" + "real-domain.com> 1 +0000\n\nsafe").includes("non-example commit email"));
});

test("public attribution leaves source files, message bodies and unknown system identities strict", () => {
  const header = `committer GitHub <${githubSystemEmail}> 1 +0000`;
  assert.ok(inspectText(header).includes("non-example email address"));
  assert.ok(inspectCommit(`author Example <author@example.com> 1 +0000\n\n${header}`).includes("non-example email address"));
  assert.ok(inspectCommit(`committer Somebody Else <${githubSystemEmail}> 1 +0000\n\nsafe`).includes("non-example commit email"));
});

test("public attribution does not hide credentials or private deployment values", () => {
  const text = `author dependabot[bot] <${dependabotEmail}> 1 +0000\n\nprivate-marker\nghp_${"x".repeat(36)}`;
  const problems = inspectCommit(text, ["private-marker"]);
  assert.ok(problems.includes("GitHub credential"));
  assert.ok(problems.includes("private deployment value"));
});

test("public attribution recognizes only the known Dependabot support sign-off", () => {
  const trailer = "Signed-off-by: dependabot[bot] <support@" + "github.com>";
  const bot = `author dependabot[bot] <${dependabotEmail}> 1 +0000\ncommitter GitHub <${githubSystemEmail}> 1 +0000\n\nBump a fixture dependency\n\n${trailer}\n`;
  assert.deepEqual(inspectCommit(bot), []);
  assert.ok(inspectText(trailer).includes("non-example email address"));
  assert.ok(inspectCommit(`author Example <author@example.com> 1 +0000\n\n${trailer}`).includes("non-example email address"));
  assert.ok(inspectCommit(bot.replace("Signed-off-by: dependabot[bot]", "Signed-off-by: Somebody Else")).includes("non-example email address"));
});

const pullRequestMerge = { sha: "1".repeat(40), head: "2".repeat(40), base: "3".repeat(40) };
const generatedMerge = [
  `tree ${"4".repeat(40)}`,
  `parent ${pullRequestMerge.base}`,
  `parent ${pullRequestMerge.head}`,
  "author Temporary Merge Author <temporary@" + "real-domain.com> 1 +0000",
  "committer GitHub <noreply@" + "github.com> 1 +0000",
  "",
  `Merge ${pullRequestMerge.head} into ${pullRequestMerge.base}`,
  "",
].join("\n");

test("GitHub PR merge attribution is accepted only with verified temporary-merge context", () => {
  assert.deepEqual(inspectCommit(generatedMerge, [], pullRequestMerge), []);
  assert.ok(inspectCommit(generatedMerge).includes("non-example commit email"));
});

test("GitHub PR merge context fails closed for mismatched parents, messages or platform identity", () => {
  const invalid = [
    generatedMerge.replace(`parent ${pullRequestMerge.base}`, `parent ${"5".repeat(40)}`),
    generatedMerge.replace(`parent ${pullRequestMerge.head}`, `parent ${"6".repeat(40)}`),
    generatedMerge.replace("committer GitHub", "committer Somebody Else"),
    generatedMerge.replace(`tree ${"4".repeat(40)}`, `tree ${"4".repeat(40)}\nparent ${"7".repeat(40)}`),
    generatedMerge + "Unexpected commit message content\n",
  ];
  for (const text of invalid) assert.throws(() => inspectCommit(text, [], pullRequestMerge), /synthetic pull-request merge/);
});

test("GitHub PR merge normalization does not hide credentials or private deployment values", () => {
  const header = `gpgsig ghp_${"x".repeat(36)}\nencoding private-marker`;
  const text = generatedMerge.replace("\n\n", `\n${header}\n\n`);
  const problems = inspectCommit(text, ["private-marker"], pullRequestMerge);
  assert.ok(problems.includes("GitHub credential"));
  assert.ok(problems.includes("private deployment value"));
});
