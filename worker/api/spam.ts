import { HttpError, json, readJson } from "../security";
import { hash } from "../crypto";
import {
  normalizeSpamRule,
  publicSpamRule,
  toSpamRule,
  type SpamRule,
} from "../spam";
import type { Env } from "../types";
import { validId } from "../validation";

interface SpamRuleRow {
  id: string;
  field: SpamRule["field"];
  operator: SpamRule["operator"];
  pattern: string;
  action: SpamRule["action"];
  enabled: number;
  created_at: number;
}

export async function handleSpam(request: Request, env: Env, owner: string): Promise<Response | undefined> {
  const { pathname } = new URL(request.url);
  const { method } = request;
  if (pathname === "/api/spam/rules" && method === "GET") {
    const { results } = await env.MAIL_DB.prepare(
      "SELECT id,field,operator,pattern,action,enabled,created_at FROM spam_rules ORDER BY created_at DESC,id DESC",
    ).all<SpamRuleRow>();
    return json({ rules: results.map((row) => publicSpamRule(toSpamRule(row))) });
  }

  if (pathname === "/api/spam/rules" && method === "POST") {
    const input = normalizeSpamRule(await readJson(request));
    const id = await hash(`${owner}:spam-rule:${crypto.randomUUID()}`);
    const createdAt = Date.now();
    try {
      await env.MAIL_DB.prepare(
        `INSERT INTO spam_rules(id,field,operator,pattern,action,enabled,created_at)
         VALUES (?,?,?,?,?,?,?)`,
      ).bind(id, input.field, input.operator, input.pattern, input.action, 1, createdAt).run();
    } catch (error) {
      if (String(error).toLowerCase().includes("unique")) {
        throw new HttpError(409, "That spam rule already exists.");
      }
      throw error;
    }
    const rule: SpamRule = { id, ...input, createdAt };
    return json({ rule: publicSpamRule(rule) }, 201);
  }

  const match = pathname.match(/^\/api\/spam\/rules\/([a-zA-Z0-9-]+)$/);
  if (!match) return undefined;
  const id = validId(match[1]);
  if (method === "PATCH") {
    const patch = await readJson<Record<string, unknown>>(request, 1024);
    if (typeof patch.enabled !== "boolean") throw new HttpError(400, "Enabled must be a boolean.");
    await env.MAIL_DB.prepare("UPDATE spam_rules SET enabled=? WHERE id=?")
      .bind(patch.enabled ? 1 : 0, id).run();
    return json({ ok: true });
  }
  if (method === "DELETE") {
    await env.MAIL_DB.prepare("DELETE FROM spam_rules WHERE id=?").bind(id).run();
    return json({ ok: true });
  }
  throw new HttpError(404, "Not found.");
}
