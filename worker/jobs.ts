import type { Env, MailJob } from "./types";
import { ingestEmail } from "./inbound";
import { sendQueued } from "./outbound";
import { safeCode } from "./validation";

export async function consumeJobs(batch: MessageBatch<MailJob>, env: Env) {
  for (const message of batch.messages) {
    try {
      if (message.body.kind === "ingest") await ingestEmail(message.body.id, env);
      else if (message.body.kind === "send") await sendQueued(message.body.id, env);
      else throw new Error("Unknown mailbox job");
      message.ack();
    } catch (error) {
      console.error(JSON.stringify({ event: "mail_job_failed", kind: message.body.kind, code: safeCode(error) }));
      message.retry({ delaySeconds: 30 });
    }
  }
}
