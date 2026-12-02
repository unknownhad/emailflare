ALTER TABLE messages ADD COLUMN spam_rule_id TEXT;
ALTER TABLE messages ADD COLUMN spam_reason TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN source_ip TEXT NOT NULL DEFAULT '';
ALTER TABLE messages ADD COLUMN unsubscribe_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE messages ADD COLUMN blocked_remote_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX messages_spam_rule ON messages(spam_rule_id);
CREATE TABLE spam_rules (
  id TEXT PRIMARY KEY,
  field TEXT NOT NULL CHECK (field IN ('sender','source_ip','subject')),
  operator TEXT NOT NULL CHECK (operator IN ('equals','contains')),
  pattern TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('spam','reject')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX spam_rules_unique ON spam_rules(field,operator,pattern);
CREATE INDEX spam_rules_enabled ON spam_rules(enabled,created_at);
