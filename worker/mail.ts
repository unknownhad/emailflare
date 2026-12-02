// Compatibility barrel for integrations and tests that historically imported mail handlers here.
export { hash } from "./crypto";
export { base64 } from "./encoding";
export { receiveEmail, ingestEmail } from "./inbound";
export { enforceSendLimit, archiveOutbound, sendQueued } from "./outbound";
export { consumeJobs } from "./jobs";
