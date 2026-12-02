import { HttpError } from "./security";
import type { Env } from "./types";
import { normalizeEmail } from "./validation";

export type SpamRuleField = "sender" | "source_ip" | "subject";
export type SpamRuleOperator = "equals" | "contains";
export type SpamRuleAction = "spam" | "reject";

export interface SpamRule {
  id: string;
  field: SpamRuleField;
  operator: SpamRuleOperator;
  pattern: string;
  action: SpamRuleAction;
  enabled: boolean;
  createdAt: number;
}

export interface SpamMatchContext {
  sender: string;
  subject: string;
  sourceIp?: string;
}

interface SpamRuleRow {
  id: string;
  field: SpamRuleField;
  operator: SpamRuleOperator;
  pattern: string;
  action: SpamRuleAction;
  enabled: number;
  created_at: number;
}

const SUBJECT_LIMIT = 200;
const IPV4_PART = /^(?:0|[1-9]\d{0,2})$/;
const IPV6_PART = /^[0-9a-f]{1,4}$/i;

export function isIpAddress(value: string) {
  const input = value.trim();
  const ipv4 = input.split(".");
  if (ipv4.length === 4 && ipv4.every((part) => IPV4_PART.test(part) && Number(part) <= 255)) return true;
  if (!input.includes(":") || !/^[0-9a-f:]+$/i.test(input) || input.includes(":::")) return false;
  const compressed = input.includes("::");
  if (compressed && input.indexOf("::") !== input.lastIndexOf("::")) return false;
  const parts = input.split(":");
  if (parts.some((part) => part && !IPV6_PART.test(part))) return false;
  return compressed ? parts.filter(Boolean).length < 8 : parts.length === 8;
}

export function normalizeSpamRule(input: unknown): Omit<SpamRule, "id" | "createdAt"> {
  if (!input || typeof input !== "object") throw new HttpError(400, "Invalid spam rule.");
  const value = input as Record<string, unknown>;
  const field = value.field;
  const operator = value.operator;
  const action = value.action;
  if (field !== "sender" && field !== "source_ip" && field !== "subject") {
    throw new HttpError(400, "Choose a sender, source IP or subject rule.");
  }
  if (operator !== "equals" && operator !== "contains") {
    throw new HttpError(400, "Invalid spam rule operator.");
  }
  if (action !== "spam" && action !== "reject") {
    throw new HttpError(400, "Choose spam or reject as the rule action.");
  }
  if ((field !== "subject" && operator !== "equals") || (field === "subject" && operator !== "contains")) {
    throw new HttpError(400, "That operator is not valid for this rule field.");
  }
  if (typeof value.pattern !== "string" || !value.pattern.trim() || /[\r\n\0]/.test(value.pattern)) {
    throw new HttpError(400, "Enter a valid spam rule value.");
  }

  let pattern = value.pattern.trim();
  if (field === "sender") {
    pattern = normalizeEmail(pattern);
  } else if (field === "source_ip") {
    if (!isIpAddress(pattern)) throw new HttpError(400, "Enter one exact IPv4 or IPv6 address.");
    pattern = pattern.toLowerCase();
  } else {
    if (pattern.length > SUBJECT_LIMIT) throw new HttpError(400, "Subject rules must be at most 200 characters.");
    pattern = pattern.toLowerCase();
  }
  return { field, operator, pattern, action, enabled: true };
}

export function matchesSpamRule(rule: SpamRule, context: SpamMatchContext) {
  if (!rule.enabled) return false;
  if (rule.field === "sender") return context.sender.toLowerCase() === rule.pattern;
  if (rule.field === "source_ip") return !!context.sourceIp && context.sourceIp.toLowerCase() === rule.pattern;
  return context.subject.toLowerCase().includes(rule.pattern);
}

export function findSpamRule(rules: SpamRule[], context: SpamMatchContext) {
  const matches = rules.filter((rule) => matchesSpamRule(rule, context));
  return matches.find((rule) => rule.action === "reject") || matches[0];
}

export async function activeSpamRules(env: Env) {
  const { results } = await env.MAIL_DB.prepare(
    "SELECT id,field,operator,pattern,action,enabled,created_at FROM spam_rules WHERE enabled=1 ORDER BY created_at ASC,id ASC",
  ).all<SpamRuleRow>();
  return results.map(toSpamRule);
}

export function toSpamRule(row: SpamRuleRow): SpamRule {
  return {
    id: row.id,
    field: row.field,
    operator: row.operator,
    pattern: row.pattern,
    action: row.action,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
  };
}

export function publicSpamRule(rule: SpamRule) {
  return rule;
}
