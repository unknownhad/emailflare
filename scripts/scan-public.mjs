import { access, readFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32 } from "node:zlib";
import { publicEntries, publicFiles } from "./public-files.mjs";

export function inspectText(text, deny = []) {
  const problems = [];
  const rules = [
    ["private-key material", /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/],
    ["GitHub credential", /\b(?:gh[pousr]_[a-zA-Z0-9_]{20,255}|github_pat_[a-zA-Z0-9_]{20,255})\b/],
    ["stored OAuth credential", /\b(?:oauth_token|refresh_token)\s*["']?\s*[:=]\s*["'][A-Za-z0-9._-]{20,}/],
    ["embedded JWT", /\beyJ[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\.[A-Za-z0-9_-]{15,}\b/],
    ["personal absolute path", /(?:[A-Za-z]:[\\/]+Users[\\/]+(?!Public(?:[\\/]|$)|<)[a-zA-Z0-9_.-]+|\/home\/(?!<|example\b|user\b)[a-zA-Z0-9_.-]+)\b/],
    ["embedded Cloudflare identifier", /["'][a-f0-9]{32}["']/],
  ];
  for (const [name, pattern] of rules) if (pattern.test(text)) problems.push(name);
  const addresses = text.match(/[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@(?:[a-zA-Z0-9-]+\.)+[a-zA-Z]{2,}/g) || [];
  if (addresses.some((address) => {
    const domain = address.split("@")[1].toLowerCase();
    return !/^(?:[a-z0-9-]+\.)*example\.(?:com|net|org)$/.test(domain) &&
      !/(?:^|\.)(?:example|test|invalid|localhost)$/.test(domain);
  })) problems.push("non-example email address");
  if (deny.some((value) => typeof value === "string" && value.length >= 5 && text.toLowerCase().includes(value.toLowerCase()))) {
    problems.push("private deployment value");
  }
  return problems;
}

export function inspectPublicFile(file, bytes, deny = []) {
  if (!file.endsWith(".png")) {
    if (bytes.includes(0)) return ["unexpected binary file"];
    return inspectText(bytes.toString("utf8"), deny);
  }
  if (!/^docs\/screenshots\/[a-z0-9-]+\.png$/.test(file)) return ["PNG outside documentation screenshot directory"];
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (bytes.length > 2 * 1024 * 1024 || !bytes.subarray(0, 8).equals(signature)) return ["invalid or oversized screenshot"];
  const allowed = new Set(["IHDR", "IDAT", "IEND", "sRGB", "gAMA", "cHRM", "pHYs"]);
  let offset = 8, header = false, image = false;
  while (offset + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const end = offset + length + 12;
    if (end > bytes.length) return ["truncated screenshot"];
    const type = bytes.toString("ascii", offset + 4, offset + 8);
    if (!allowed.has(type)) return ["screenshot contains unapproved metadata"];
    if (crc32(bytes.subarray(offset + 4, end - 4)) !== bytes.readUInt32BE(end - 4)) return ["invalid screenshot checksum"];
    if (!header) {
      if (type !== "IHDR" || length !== 13) return ["invalid screenshot header"];
      const width = bytes.readUInt32BE(offset + 8), height = bytes.readUInt32BE(offset + 12);
      if (!width || !height || width > 4096 || height > 4096) return ["invalid screenshot dimensions"];
      header = true;
    } else if (type === "IHDR") return ["duplicate screenshot header"];
    if (type === "IDAT") image = true;
    if (type === "IEND") return image && length === 0 && end === bytes.length ? [] : ["invalid screenshot end"];
    offset = end;
  }
  return ["incomplete screenshot"];
}

let wslRunner;
function gitProcess(root, args, input, encoding = "utf8") {
  const options = { cwd: root, encoding, input, maxBuffer: 16 * 1024 * 1024, windowsHide: true };
  let result = spawnSync("git", args, options);
  if (result.error?.code === "ENOENT" && process.platform === "win32") {
    if (!wslRunner) {
      const distros = process.env.EMAILFLARE_WSL_DISTRO ? [process.env.EMAILFLARE_WSL_DISTRO] : [undefined, "Debian"];
      for (const distro of distros) {
        const prefix = distro ? ["-d", distro] : [];
        const probe = spawnSync("wsl.exe", [...prefix, "--exec", "git", "--version"], { ...options, encoding: "utf8", input: undefined });
        if (probe.status === 0) { wslRunner = prefix; break; }
      }
    }
    if (wslRunner) result = spawnSync("wsl.exe", [...wslRunner, "--cd", root, "--exec", "git", ...args], options);
  }
  return result;
}

export const gitCommand = (root, ...args) => gitProcess(root, args);

function gitObjects(root, specs) {
  const result = gitProcess(root, ["cat-file", "--batch"], specs.map((spec) => `${spec}\n`).join(""), null);
  if (result.status !== 0) throw new Error("Could not read Git objects.");
  const output = result.stdout;
  const objects = new Map();
  let offset = 0;
  for (const spec of specs) {
    const end = output.indexOf(10, offset);
    const header = output.subarray(offset, end).toString("utf8");
    const match = /^([a-f0-9]{40,64}) (blob|tree|commit|tag) (\d+)$/.exec(header);
    if (end < 0 || !match) throw new Error("Unexpected Git object.");
    const size = Number(match[3]);
    offset = end + 1;
    if (!Number.isSafeInteger(size) || offset + size >= output.length || output[offset + size] !== 10) {
      throw new Error("Truncated Git object.");
    }
    objects.set(spec, { id: match[1], type: match[2], bytes: output.subarray(offset, offset + size) });
    offset += size + 1;
  }
  return objects;
}

function allowedFile(file) {
  return publicEntries.some((entry) => file === entry || file.startsWith(`${entry}/`)) &&
    !/(?:^|\/)(?:\.env(?:\.|$)|\.dev\.vars|node_modules|ops|archive-|\.wrangler)|\.(?:eml|pem|key|sqlite|db)$/.test(file);
}

function validPullRequestMerge(merge) {
  return ["sha", "base", "head"].every((key) => typeof merge?.[key] === "string" && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(merge[key])) &&
    new Set([merge.sha, merge.base, merge.head]).size === 3;
}

function normalizePullRequestMerge(text, merge) {
  const separator = text.indexOf("\n\n");
  const headers = text.slice(0, separator);
  const parents = [...headers.matchAll(/^parent ([a-f0-9]+)$/gm)].map((match) => match[1]);
  const authors = headers.match(/^author .+$/gm) || [];
  const committers = headers.match(/^committer .+$/gm) || [];
  const githubCommitter = new RegExp("^committer GitHub <noreply@" + "github\\.com> \\d+ [+-]\\d{4}$");
  if (!validPullRequestMerge(merge) || separator < 0 || parents.length !== 2 ||
    parents[0] !== merge.base || parents[1] !== merge.head || authors.length !== 1 || committers.length !== 1 ||
    !githubCommitter.test(committers[0]) ||
    text.slice(separator + 2).trimEnd() !== `Merge ${merge.head} into ${merge.base}`) {
    throw new Error("Unverified synthetic pull-request merge; refusing to normalize attribution.");
  }
  // GitHub supplies this temporary attribution. Only its email fields change;
  // source commits, commit messages, other headers and every tree remain scanned.
  return headers.replace(/^(author|committer) (.+) <[^<>\n]*>( \d+ [+-]\d{4})$/gm,
    "$1 $2 <github-merge@example.com>$3") + text.slice(separator);
}

export function inspectCommit(text, deny = [], pullRequestMerge) {
  // Public GitHub noreply identities are intentional commit attribution, not
  // mailbox data. Other non-example emails are flagged without printing them.
  if (pullRequestMerge) text = normalizePullRequestMerge(text, pullRequestMerge);
  const originalSeparator = text.indexOf("\n\n");
  const originalHeaders = originalSeparator < 0 ? text : text.slice(0, originalSeparator);
  const dependabot = /^author dependabot\[bot\] <(?:\d+\+)?dependabot\[bot\]@users\.noreply\.github\.com> \d+ [+-]\d{4}$/m.test(originalHeaders);
  let cleaned = text.replace(/[a-zA-Z0-9+_.-]+(?:\[bot\])?@users\.noreply\.github\.com\b/g, "author@example.com");
  const separator = cleaned.indexOf("\n\n");
  const headerEnd = separator < 0 ? cleaned.length : separator;
  const systemAttribution = new RegExp("^((?:author|committer|tagger) GitHub <)noreply@" +
    "github\\.com(> \\d+ [+-]\\d{4})$", "gm");
  cleaned = cleaned.slice(0, headerEnd).replace(systemAttribution, "$1author@example.com$2") + cleaned.slice(headerEnd);
  if (dependabot && separator >= 0) {
    const trailer = new RegExp("^Signed-off-by: dependabot\\[bot\\] <support@" + "github\\.com>$", "gm");
    const bodyStart = cleaned.indexOf("\n\n");
    cleaned = cleaned.slice(0, bodyStart) + cleaned.slice(bodyStart).replace(trailer, "Signed-off-by: dependabot[bot] <author@example.com>");
  }
  const problems = inspectText(cleaned, deny);
  for (const match of cleaned.matchAll(/^(?:author|committer|tagger) .+ <([^>]*)>/gm)) {
    if (match[1] && !/@(?:[a-z0-9.-]*example\.(?:com|net|org)|[a-z0-9.-]*\.(?:example|test|invalid|localhost))$/i.test(match[1])) {
      problems.push("non-example commit email");
    }
  }
  return [...new Set(problems)];
}

export async function scanHistory(root, { deny = [], pullRequestMerge } = {}) {
  const listed = gitCommand(root, "rev-list", "--objects", "--all", "--no-object-names");
  if (listed.status !== 0) throw new Error("History scanning requires Git and a repository.");
  const ids = [...new Set(listed.stdout.trim().split(/\r?\n/).filter(Boolean))];
  if (ids.some((id) => !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(id))) throw new Error("Unexpected history object identifier.");
  if (!ids.length) throw new Error("No committed history to validate.");
  const objects = gitObjects(root, ids);
  if (pullRequestMerge) {
    const head = gitCommand(root, "rev-parse", "HEAD");
    if (!validPullRequestMerge(pullRequestMerge) || head.status !== 0 ||
      head.stdout.trim() !== pullRequestMerge.sha || objects.get(pullRequestMerge.sha)?.type !== "commit") {
      throw new Error("The checked-out commit is not the expected synthetic pull-request merge.");
    }
  }
  const failures = new Set();
  const visited = new Set();
  const versions = new Set();
  let commits = 0;
  function visit(id, prefix = "", depth = 0) {
    if (depth > 100) throw new Error("History tree exceeds the safety depth bound.");
    const key = `${id}:${prefix}`;
    if (visited.has(key)) return;
    visited.add(key);
    const tree = objects.get(id);
    if (tree?.type !== "tree") throw new Error("Missing history tree.");
    let offset = 0;
    while (offset < tree.bytes.length) {
      const space = tree.bytes.indexOf(32, offset);
      const nul = tree.bytes.indexOf(0, space + 1);
      const mode = tree.bytes.toString("ascii", offset, space);
      const name = tree.bytes.toString("utf8", space + 1, nul);
      const next = nul + 1 + id.length / 2;
      if (space < offset || nul < space || next > tree.bytes.length || !name || /[\\/\x00-\x1f\x7f:]/.test(name) || [".", ".."].includes(name)) {
        throw new Error("Unsafe path in committed history.");
      }
      const childId = tree.bytes.subarray(nul + 1, next).toString("hex");
      const file = prefix + name;
      offset = next;
      if (mode === "40000") visit(childId, `${file}/`, depth + 1);
      else if (mode === "100644" || mode === "100755") {
        const version = `${childId}:${file}`;
        if (versions.has(version)) continue;
        versions.add(version);
        if (!allowedFile(file)) {
          failures.add(`${file}: not allowed in publishable history`);
          continue;
        }
        const blob = objects.get(childId);
        if (blob?.type !== "blob") throw new Error("Missing historical file.");
        for (const problem of inspectPublicFile(file, blob.bytes, deny)) failures.add(`${file}: ${problem}`);
      } else failures.add(`${file}: symlink, submodule or unsupported mode in history`);
    }
  }
  for (const object of objects.values()) {
    if (object.type === "commit" || object.type === "tag") {
      const merge = object.type === "commit" && object.id === pullRequestMerge?.sha ? pullRequestMerge : undefined;
      for (const problem of inspectCommit(object.bytes.toString("utf8"), deny, merge)) {
        failures.add(`${object.type} ${object.id.slice(0, 12)}: ${problem}`);
      }
    }
    if (object.type === "commit") {
      commits++;
      const tree = /^tree ([a-f0-9]{40,64})\n/.exec(object.bytes.toString("utf8"));
      if (!tree) throw new Error("Invalid commit tree.");
      visit(tree[1]);
    }
  }
  if (failures.size) throw new Error(`History privacy scan failed (values deliberately omitted):\n${[...failures].join("\n")}`);
  return { commits, fileVersions: versions.size };
}

export async function scanPublic(root, { staged = false, deny = [] } = {}) {
  const git = (...args) => gitCommand(root, ...args);
  const tracked = git("ls-files", "--cached", "-z");
  const hasGit = await access(join(root, ".git")).then(() => true, () => false);
  if (hasGit && tracked.status !== 0) throw new Error("Cannot inspect this repository's index. Install Git, or run the scan in the Git/WSL environment.");
  if (staged && tracked.status !== 0) throw new Error("Staged scanning requires a Git repository.");
  const indexed = tracked.status === 0 ? tracked.stdout.split("\0").filter(Boolean) : [];
  if (indexed.some((file) => /[\r\n:]/.test(file))) throw new Error("Unsafe path in the Git index.");
  const files = staged ? indexed : [...new Set([...(await publicFiles(root)), ...indexed])];
  const objects = staged && files.length ? gitObjects(root, files.map((file) => `:${file}`)) : new Map();
  const failures = [];
  for (const file of files) {
    if (!allowedFile(file)) {
      failures.push(`${file}: not allowed in publishable source`);
      continue;
    }
    const bytes = staged ? objects.get(`:${file}`).bytes : await readFile(join(root, file));
    for (const problem of inspectPublicFile(file, bytes, deny)) failures.push(`${file}: ${problem}`);
  }
  if (failures.length) throw new Error(`Publish safety scan failed (values deliberately omitted):\n${failures.join("\n")}`);
  return files.length;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = resolve(import.meta.dirname, "..");
    const deny = process.env.EMAILFLARE_SCAN_DENY_FILE
      ? JSON.parse(await readFile(process.env.EMAILFLARE_SCAN_DENY_FILE, "utf8")) : [];
    if (process.argv.includes("--history")) {
      let pullRequestMerge;
      if (process.env.GITHUB_ACTIONS === "true" && process.env.GITHUB_EVENT_NAME === "pull_request") {
        if (!process.env.GITHUB_EVENT_PATH || !process.env.GITHUB_REPOSITORY) throw new Error("Missing GitHub pull-request event context.");
        const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, "utf8"));
        if (event.pull_request?.base?.repo?.full_name !== process.env.GITHUB_REPOSITORY) {
          throw new Error("GitHub pull-request event repository does not match.");
        }
        pullRequestMerge = {
          sha: process.env.GITHUB_SHA, base: event.pull_request?.base?.sha, head: event.pull_request?.head?.sha,
        };
      }
      const result = await scanHistory(root, { deny, pullRequestMerge });
      console.log(`History privacy scan passed: ${result.commits} commits, ${result.fileVersions} file versions. No history was changed.`);
      if (pullRequestMerge) console.log("Verified temporary PR-merge attribution normalized; all source commits and trees were scanned.");
    } else {
      const count = await scanPublic(root, { staged: process.argv.includes("--staged"), deny });
      console.log(`Publish safety scan passed: ${count} files. Text patterns and screenshot metadata checked.`);
    }
    console.log("Review image contents, staged diffs and commit metadata before publishing; this is not a complete secret detector.");
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
