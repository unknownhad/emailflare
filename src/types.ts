export interface Session {
  owner: string;
  addresses: string[];
  sendingEnabled: boolean;
  maxAttachmentBytes: number;
  version: string;
}
export interface MailSummary {
  id: string;
  mailbox: string;
  direction: string;
  folder: string;
  status: string;
  from_address: string;
  from_name: string;
  to: string[];
  cc: string[];
  subject: string;
  snippet: string;
  received_at: number;
  unread: number;
  starred: number;
  attachment_count: number;
  error_code?: string;
  spam_reason?: string;
  blocked_remote_count?: number;
}
export interface MessageUpdate {
  folder?: string;
  unread?: boolean;
  starred?: boolean;
}
export interface UnsubscribeLink {
  url: string;
  source: "header" | "body";
}
export interface SpamRule {
  id: string;
  field: "sender" | "source_ip" | "subject";
  operator: "equals" | "contains";
  pattern: string;
  action: "spam" | "reject";
  enabled: boolean;
  createdAt: number;
}
export interface FullMessage extends MailSummary {
  bcc?: string[];
  reply_to: string;
  message_id: string;
  references_header: string;
  body: { text: string; html: string };
  attachments: { id: string; filename: string; content_type: string; size: number; content_id?: string | null }[];
  unsubscribeLinks: UnsubscribeLink[];
  blockedRemoteCount: number;
}
export interface Draft {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  updatedAt?: number;
}
