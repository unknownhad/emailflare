import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";

// Explicit release allowlist. Runtime configuration, mail and backups are never exports.
export const publicEntries = [
  "src", "worker", "shared", "migrations", "public", "test", "scripts", "installer", "docs", ".github", ".githooks",
  "index.html", "package.json", "package-lock.json", "tsconfig.json", "vite.config.ts",
  "vitest.config.ts", "playwright.config.ts", "wrangler.example.jsonc",
  ".gitignore", ".gitattributes", "README.md", "SECURITY.md", "TODO.md", "CONTRIBUTING.md", "LICENSE", "NOTICE",
];
export async function publicFiles(root) {
  const result = [];
  async function visit(name) {
    const path = join(root, name);
    let info;
    try { info = await lstat(path); } catch (error) { if (error.code === "ENOENT") return; throw error; }
    if (info.isSymbolicLink()) throw new Error(`Symlinks are not allowed in releases: ${name}`);
    if (info.isDirectory()) {
      for (const child of await readdir(path)) await visit(`${name}/${child}`);
    } else result.push(name);
  }
  for (const name of publicEntries) await visit(name);
  return result.sort();
}
