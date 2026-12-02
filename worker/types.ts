export interface SendPayload {
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string;
  inReplyTo?: string;
  references?: string;
  draftId?: string;
}

export interface OutboundAttachment {
  filename: string;
  type: string;
  content: string;
  disposition: "attachment";
}

export interface OutboundMessage {
  from: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  headers?: Record<string, string>;
  attachments?: OutboundAttachment[];
}

export type MailJob = { kind: "ingest" | "send"; id: string };

export interface Env {
  MAIL_DB: D1Database;
  MAIL_BUCKET: R2Bucket;
  MAIL_QUEUE: Queue<MailJob>;
  EMAIL: { send(message: OutboundMessage): Promise<{ messageId: string }> };
  ASSETS: Fetcher;
  APP_ORIGIN: string;
  OWNER_EMAIL: string;
  MAILBOX_ADDRESSES: string;
  FORWARD_TO: string;
  ACCESS_TEAM_DOMAIN: string;
  ACCESS_AUD: string;
  SENDING_ENABLED: string;
  DAILY_SEND_LIMIT: string;
}

export interface MessageRow {
  id: string;
  mailbox: string;
  direction: "inbound" | "outbound";
  folder: string;
  status: string;
  from_address: string;
  from_name: string;
  to_json: string;
  cc_json: string;
  bcc_json: string;
  reply_to: string;
  subject: string;
  snippet: string;
  message_id: string;
  in_reply_to: string;
  references_header: string;
  received_at: number;
  unread: number;
  starred: number;
  size: number;
  attachment_count: number;
  raw_key: string | null;
  content_key: string | null;
  payload_key: string | null;
  provider_message_id: string | null;
  error_code: string | null;
  forward_status: string | null;
  spam_rule_id: string | null;
  spam_reason: string;
  source_ip: string;
  unsubscribe_json: string;
  blocked_remote_count: number;
}
