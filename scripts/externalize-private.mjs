// One-time migration for a pre-installer checkout. No Cloudflare API calls.
import { access, mkdir, readFile, rename } from "node:fs/promises";
import { dirname, join } from "node:path";
import { instanceDir, projectRoot, relocateConfig, stateRoot, writePrivateJson } from "../installer/paths.mjs";

const home = stateRoot();
const archive = join(home, `archive-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const privateFiles = [
  "ops", "wrangler.jsonc", ".wrangler", "dist", "release", "test-results", "playwright-report",
  "node_modules/.cache", "node_modules/.vite", "node_modules/.vite-temp",
];
const exists = async (path) => { try { await access(path); return true; } catch { return false; } };
let config;
if (await exists(join(projectRoot, "wrangler.jsonc"))) {
  config = JSON.parse(await readFile(join(projectRoot, "wrangler.jsonc"), "utf8"));
  if (await exists(join(instanceDir(config.name, home), "wrangler.jsonc"))) {
    throw new Error("An external configuration already exists; refusing to overwrite it.");
  }
}
await mkdir(archive, { recursive: true, mode: 0o700 });
for (const file of privateFiles) {
  if (await exists(join(projectRoot, file))) {
    await mkdir(dirname(join(archive, file)), { recursive: true, mode: 0o700 });
    await rename(join(projectRoot, file), join(archive, file));
  }
}
if (config) {
  await writePrivateJson(join(instanceDir(config.name, home), "wrangler.jsonc"), relocateConfig(config));
  await writePrivateJson(join(home, "active.json"), { name: config.name });
}
console.log(`Private state preserved outside the source tree: ${archive}`);
console.log("External deployment paths were adjusted. No live resources or emails were changed.");
