import { MAX_INLINE_IMAGE_BYTES, rasterImageInfo } from "../../shared/images";
import { base64 } from "../encoding";
import { HttpError, json, readLimited } from "../security";
import type { Env } from "../types";

export async function inlineImage(attachment: { object_key: string; content_id: string | null; size: number }, env: Env) {
  if (!attachment.content_id) throw new HttpError(415, "This attachment is download-only.");
  if (attachment.size > MAX_INLINE_IMAGE_BYTES) throw new HttpError(413, "This inline image is too large to preview. Download the original attachment.");
  const object = await env.MAIL_BUCKET.get(attachment.object_key);
  if (!object) throw new HttpError(404, "Attachment not found.");
  if (object.size > MAX_INLINE_IMAGE_BYTES) throw new HttpError(413, "This inline image is too large to preview.");
  const bytes = await readLimited(object.body, MAX_INLINE_IMAGE_BYTES);
  const image = rasterImageInfo(bytes);
  if (!image) throw new HttpError(415, "This image format or size cannot be previewed safely. Download the original attachment.");
  return json({ dataUrl: `data:${image.type};base64,${base64(bytes)}`, width: image.width, height: image.height });
}
