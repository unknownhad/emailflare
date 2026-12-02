export const FOLDERS = ["inbox", "sent", "archive", "trash", "spam"] as const;

export const MAX_INBOUND = 25 * 1024 * 1024;
export const MAX_ATTACHMENTS = 10 * 1024 * 1024;
export const MAX_REQUEST = 15 * 1024 * 1024;
export const MAX_MESSAGE_TEXT = 200 * 1024;
export const MAX_STORED_BODY = 2 * 1024 * 1024;
export const MAX_SEARCH_TEXT = 256 * 1024;
export const MAX_SUBJECT = 998;
export const MAX_FROM_NAME = 300;
export const MAX_MESSAGE_ID = 1000;
export const MAX_REFERENCES = 2000;
export const MAX_MIME_ATTACHMENTS = 100;

export const MIME_LIMITS = {
  attachmentEncoding: "arraybuffer",
  maxNestingDepth: 20,
  maxHeadersSize: 256 * 1024,
  maxPartCount: 4096,
  maxRfc822NestingDepth: 8,
  maxForwardedAddresses: 4096,
} as const;
