import { useEffect, useState } from "react";
import { Ban, Check, LoaderCircle, Plus, Shield, Trash2, X } from "lucide-react";
import { api, jsonRequest } from "../api";
import type { SpamRule } from "../types";

type SpamRulesProps = {
  onClose(): void;
  onChanged(): void;
};

const fieldLabels = {
  sender: "Sender email",
  source_ip: "Source IP",
  subject: "Subject contains",
} as const;

export default function SpamRules({ onClose, onChanged }: SpamRulesProps) {
  const [rules, setRules] = useState<SpamRule[]>([]);
  const [field, setField] = useState<SpamRule["field"]>("sender");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<SpamRule["action"]>("spam");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ rules: SpamRule[] }>("/api/spam/rules").then((value) => setRules(value.rules))
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }, []);

  async function addRule() {
    if (!pattern.trim() || busy) return;
    setBusy("add");
    setError("");
    try {
      const result = await api<{ rule: SpamRule }>("/api/spam/rules", {
        ...jsonRequest("POST", {
          field,
          operator: field === "subject" ? "contains" : "equals",
          pattern,
          action,
        }),
      });
      setRules((current) => [result.rule, ...current]);
      setPattern("");
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function toggleRule(rule: SpamRule) {
    setBusy(rule.id);
    setError("");
    try {
      await api(`/api/spam/rules/${rule.id}`, jsonRequest("PATCH", { enabled: !rule.enabled }));
      setRules((current) => current.map((item) => item.id === rule.id ? { ...item, enabled: !item.enabled } : item));
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  }

  async function removeRule(rule: SpamRule) {
    setBusy(rule.id);
    setError("");
    try {
      await api(`/api/spam/rules/${rule.id}`, { method: "DELETE" });
      setRules((current) => current.filter((item) => item.id !== rule.id));
      onChanged();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy("");
    }
  }

  return <div className="compose-backdrop">
    <section className="spam-rules" role="dialog" aria-modal="true" aria-labelledby="spam-rules-title">
      <div className="compose-titlebar">
        <div><h2 id="spam-rules-title">Spam rules</h2><p className="dialog-subtitle">New matching mail is rejected or moved to Spam before it reaches the inbox.</p></div>
        <button className="icon-button" aria-label="Close spam rules" onClick={onClose}><X size={20} /></button>
      </div>
      <div className="spam-notice"><Shield size={16} /><span>Rules apply across all configured mail domains. External images are blocked until you allow them for a message. Known tracking-like images and link attributes remain blocked. Unsubscribe links are shown for review only; Flaremail never visits them automatically.</span></div>
      <div className="spam-rule-form">
        <label>Match
          <select value={field} onChange={(event) => setField(event.target.value as SpamRule["field"])}>
            {Object.entries(fieldLabels).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
          </select>
        </label>
        <label className="rule-value">Value
          <input value={pattern} onChange={(event) => setPattern(event.target.value)} maxLength={200}
            placeholder={field === "sender" ? "sender@example.com" : field === "source_ip" ? "203.0.113.10" : "subject text"} />
        </label>
        <label>Action
          <select value={action} onChange={(event) => setAction(event.target.value as SpamRule["action"])}>
            <option value="spam">Move to Spam</option>
            <option value="reject">Reject at receipt</option>
          </select>
        </label>
        <button className="primary-button" onClick={addRule} disabled={!pattern.trim() || !!busy}><Plus size={16} />Add rule</button>
      </div>
      {field === "source_ip" && <p className="rule-warning"><Ban size={14} />Cloudflare's current email event does not expose a trusted source IP, so IP rules are stored for a future trusted adapter and are not enforced from spoofable Received headers.</p>}
      {error && <div className="inline-error" role="alert">{error}</div>}
      <div className="spam-rule-list">
        {loading && <div className="reader-loading"><LoaderCircle className="spin" size={16} />Loading rules…</div>}
        {!loading && !rules.length && <p className="empty-copy">No spam rules yet.</p>}
        {rules.map((rule) => <div className={`spam-rule ${rule.enabled ? "" : "disabled"}`} key={rule.id}>
          <span className="rule-icon">{rule.action === "reject" ? <Ban size={16} /> : <Shield size={16} />}</span>
          <div><strong>{fieldLabels[rule.field]}</strong><span>{rule.pattern}</span></div>
          <small>{rule.action === "reject" ? "Reject" : "Spam"}</small>
          <button className="quiet-button" disabled={busy === rule.id} onClick={() => toggleRule(rule)}>
            {rule.enabled ? <><Check size={14} />On</> : "Off"}
          </button>
          <button className="icon-button" aria-label={`Delete ${fieldLabels[rule.field]} rule`} disabled={busy === rule.id} onClick={() => removeRule(rule)}><Trash2 size={15} /></button>
        </div>)}
      </div>
      <footer className="dialog-footer"><span>Rules apply to new inbound messages only.</span><button className="quiet-button" onClick={onClose}>Close</button></footer>
    </section>
  </div>;
}
