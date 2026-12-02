import { cp, mkdir, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { publicFiles } from "./public-files.mjs";
import { scanPublic } from "./scan-public.mjs";

const root = resolve(import.meta.dirname, "..");
const destination = join(root, "release", `emailflare-${new Date().toISOString().replace(/[:.]/g, "-")}`);
try { await stat(destination); throw new Error("Export directory already exists."); }
catch (error) { if (error.code !== "ENOENT") throw error; }
await scanPublic(root);
for (const file of await publicFiles(root)) {
  await mkdir(resolve(destination, file, ".."), { recursive: true });
  await cp(join(root, file), join(destination, file), { errorOnExist: true, force: false });
}
await scanPublic(destination);
console.log(`Source-only Emailflare export: ${destination}`);
console.log("No configuration, credentials, mail, caches or build output were copied. Nothing was published.");
