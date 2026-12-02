CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  mailbox TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('inbound','outbound')),
  folder TEXT NOT NULL CHECK (folder IN ('inbox','sent','archive','trash','spam')),
  status TEXT NOT NULL,
  from_address TEXT NOT NULL DEFAULT '',
  from_name TEXT NOT NULL DEFAULT '',
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  bcc_json TEXT NOT NULL DEFAULT '[]',
  reply_to TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  search_text TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  in_reply_to TEXT NOT NULL DEFAULT '',
  references_header TEXT NOT NULL DEFAULT '',
  received_at INTEGER NOT NULL,
  unread INTEGER NOT NULL DEFAULT 1,
  starred INTEGER NOT NULL DEFAULT 0,
  size INTEGER NOT NULL DEFAULT 0,
  attachment_count INTEGER NOT NULL DEFAULT 0,
  raw_key TEXT,
  content_key TEXT,
  payload_key TEXT,
  send_key TEXT UNIQUE,
  payload_hash TEXT,
  provider_message_id TEXT,
  error_code TEXT,
  forward_status TEXT
);
CREATE INDEX messages_folder_date ON messages(folder, received_at DESC, id);
CREATE INDEX messages_mailbox_date ON messages(mailbox, received_at DESC);
CREATE INDEX messages_starred ON messages(starred, received_at DESC);
CREATE TABLE attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  content_type TEXT NOT NULL,
  size INTEGER NOT NULL,
  object_key TEXT NOT NULL,
  content_id TEXT
);
CREATE INDEX attachments_message ON attachments(message_id);
CREATE TABLE drafts (
  id TEXT PRIMARY KEY,
  payload_json TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE VIRTUAL TABLE messages_fts USING fts5(
  subject, from_address, from_name, search_text, content='messages', content_rowid='rowid'
);
CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, subject, from_address, from_name, search_text)
  VALUES (new.rowid, new.subject, new.from_address, new.from_name, new.search_text);
END;
CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts,rowid,subject,from_address,from_name,search_text)
  VALUES ('delete',old.rowid,old.subject,old.from_address,old.from_name,old.search_text);
END;
CREATE TRIGGER messages_au AFTER UPDATE OF subject,from_address,from_name,search_text ON messages BEGIN
  INSERT INTO messages_fts(messages_fts,rowid,subject,from_address,from_name,search_text)
  VALUES ('delete',old.rowid,old.subject,old.from_address,old.from_name,old.search_text);
  INSERT INTO messages_fts(rowid,subject,from_address,from_name,search_text)
  VALUES (new.rowid,new.subject,new.from_address,new.from_name,new.search_text);
END;
