import { Archive, FileText, Inbox, Mail, Send, Shield, Star, Trash2 } from "lucide-react";

export const folders = [
  { id: "inbox", label: "Inbox", icon: Inbox },
  { id: "starred", label: "Starred", icon: Star },
  { id: "sent", label: "Sent", icon: Send },
  { id: "drafts", label: "Drafts", icon: FileText },
  { id: "archive", label: "Archive", icon: Archive },
  { id: "all", label: "All mail", icon: Mail },
  { id: "spam", label: "Spam", icon: Shield },
  { id: "trash", label: "Trash", icon: Trash2 },
] as const;

export function formatBytes(bytes: number) {
  return bytes >= 1048576
    ? `${(bytes / 1048576).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function initials(name: string) {
  return name.replace(/@.*/, "").split(/[\s._-]+/).filter(Boolean)
    .map((word) => word[0]).slice(0, 2).join("").toUpperCase();
}

export function dateLabel(timestamp: number) {
  const date = new Date(timestamp);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function statusLabel(status: string) {
  return ({
    accepted: "Accepted by Cloudflare",
    queued: "Queued",
    sending: "Sending",
    preparing: "Preparing",
    send_failed: "Not sent",
    send_unknown: "Uncertain — verify before retrying",
    parse_error: "Original available",
    pending: "Processing",
  } as Record<string, string>)[status] || status;
}

export function splitRecipients(value: string) {
  return value.split(/[,;\s]+/).map((item) => item.trim()).filter(Boolean);
}
