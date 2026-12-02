import { spawn } from "node:child_process";
import { join } from "node:path";
import { activeConfig, projectRoot, readJson, stateRoot } from "../installer/paths.mjs";

try {
  const home = stateRoot();
  const configPath = await activeConfig();
  const config = await readJson(configPath);
  const env = { ...process.env, WRANGLER_SEND_METRICS: "false", WRANGLER_WRITE_LOGS: "false" };
  // Imported deployments retain their original system login. New installer
  // deployments use isolated credentials; token users supply an environment variable.
  const journal = await readJson(join(home, "instances", config.name, "installation.json"), {});
  if (journal.settings) env.XDG_CONFIG_HOME = join(home, "cloudflare-auth");
  const child = spawn(process.execPath, [
    join(projectRoot, "node_modules/wrangler/bin/wrangler.js"),
    ...process.argv.slice(2), "--config", configPath,
  ], { cwd: projectRoot, env, shell: false, stdio: "inherit" });
  child.on("exit", (code) => { process.exitCode = code ?? 1; });
  child.on("error", () => { console.error("Could not start Wrangler. Run npm ci."); process.exitCode = 1; });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
