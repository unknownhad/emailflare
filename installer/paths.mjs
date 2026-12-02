import { existsSync, realpathSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";

export const projectRoot = resolve(import.meta.dirname, "..");

function canonical(path) {
  if (existsSync(path)) return realpathSync(path);
  return join(canonical(dirname(path)), basename(path));
}

export function isInside(parent, child) {
  const path = relative(canonical(resolve(parent)), canonical(resolve(child)));
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

export function stateRoot(env = process.env) {
  const base = process.platform === "win32"
    ? join(env.LOCALAPPDATA || join(homedir(), "AppData", "Local"), "emailflare")
    : join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "emailflare");
  const path = resolve(env.EMAILFLARE_HOME || base);
  if (isInside(projectRoot, path)) throw new Error("EMAILFLARE_HOME must be outside the source directory.");
  return path;
}

export function instanceName(value) {
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{2,39}$/.test(value)) {
    throw new Error("Use an instance name of 3–40 lowercase letters, numbers or hyphens, starting with a letter.");
  }
  return value;
}

export function instanceDir(name, home = stateRoot()) {
  return join(home, "instances", instanceName(name));
}

export async function writePrivateJson(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value, null, 2) + "\n", { mode: 0o600, flag: "wx" });
  await rename(temporary, path);
}

export async function readJson(path, fallback) {
  try { return JSON.parse(await readFile(path, "utf8")); }
  catch (error) {
    if (error.code === "ENOENT" && fallback !== undefined) return fallback;
    throw error;
  }
}

export async function activeConfig(name, home = stateRoot()) {
  const selected = name || process.env.EMAILFLARE_INSTANCE || (await readJson(join(home, "active.json"), {})).name;
  if (!selected) throw new Error("No active installation. Run npm run setup first, or set EMAILFLARE_INSTANCE.");
  const path = join(instanceDir(selected, home), "wrangler.jsonc");
  await readFile(path); // Never silently fall back to a configuration in the repository.
  return path;
}

export function relocateConfig(config, root = projectRoot) {
  return {
    ...config,
    $schema: join(root, "node_modules/wrangler/config-schema.json"),
    main: resolve(root, config.main),
    assets: { ...config.assets, directory: resolve(root, config.assets.directory) },
    d1_databases: config.d1_databases.map((db) => ({
      ...db, migrations_dir: resolve(root, db.migrations_dir || "migrations"),
    })),
  };
}
