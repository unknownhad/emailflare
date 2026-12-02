export const MAX_INLINE_IMAGE_BYTES = 2 * 1024 * 1024;
export const MAX_INLINE_TOTAL_BYTES = 8 * 1024 * 1024;
export const MAX_MESSAGE_IMAGES = 24;

export function normalizeContentId(value: unknown) {
  if (typeof value !== "string" || value.length > 1000) return "";
  let id = value.trim().replace(/^cid:/i, "").replace(/^<|>$/g, "");
  try { id = decodeURIComponent(id).replace(/^<|>$/g, ""); } catch { return ""; }
  return /[\x00-\x20\x7f]/.test(id) ? "" : id.toLowerCase();
}

// Inspect only bounded headers, not compressed pixels. SVG/HTML and unknown
// formats never become preview data URLs, even if their MIME label says image.
export function rasterImageInfo(bytes: Uint8Array) {
  if (bytes.length < 10 || bytes.length > MAX_INLINE_IMAGE_BYTES) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (offset: number, length: number) => String.fromCharCode(...bytes.subarray(offset, offset + length));
  let type = "";
  let width = 0;
  let height = 0;
  if (bytes.length >= 24 && [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) && ascii(12, 4) === "IHDR") {
    type = "image/png";
    width = view.getUint32(16);
    height = view.getUint32(20);
  } else if (["GIF87a", "GIF89a"].includes(ascii(0, 6))) {
    type = "image/gif";
    width = view.getUint16(6, true);
    height = view.getUint16(8, true);
  } else if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    for (let segments = 0; segments < 4096 && offset + 4 <= bytes.length; segments++) {
      if (bytes[offset++] !== 0xff) return undefined;
      while (bytes[offset] === 0xff) offset++;
      const marker = bytes[offset++];
      if (marker === 0xda || marker === 0xd9 || offset + 2 > bytes.length) break;
      if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const length = view.getUint16(offset);
      if (length < 2 || offset + length > bytes.length) return undefined;
      if ([0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf].includes(marker) && length >= 8) {
        type = "image/jpeg";
        height = view.getUint16(offset + 3);
        width = view.getUint16(offset + 5);
        break;
      }
      offset += length;
    }
  } else if (bytes.length >= 25 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    for (let offset = 12, chunks = 0; chunks < 128 && offset + 8 <= bytes.length; chunks++) {
      const kind = ascii(offset, 4);
      const length = view.getUint32(offset + 4, true);
      const data = offset + 8;
      if (length > bytes.length - data) return undefined;
      if (kind === "VP8X" && length >= 10) {
        width = 1 + bytes[data + 4] + (bytes[data + 5] << 8) + (bytes[data + 6] << 16);
        height = 1 + bytes[data + 7] + (bytes[data + 8] << 8) + (bytes[data + 9] << 16);
      } else if (kind === "VP8L" && length >= 5 && bytes[data] === 0x2f) {
        const packed = view.getUint32(data + 1, true);
        width = 1 + (packed & 0x3fff);
        height = 1 + ((packed >>> 14) & 0x3fff);
      } else if (kind === "VP8 " && length >= 10 && ascii(data + 3, 3) === "\x9d\x01\x2a") {
        width = view.getUint16(data + 6, true) & 0x3fff;
        height = view.getUint16(data + 8, true) & 0x3fff;
      }
      if (width && height) { type = "image/webp"; break; }
      offset = data + length + (length % 2);
    }
  }
  if (!type || width < 1 || height < 1 || width > 8192 || height > 8192 || width * height > 16777216) return undefined;
  return { type, width, height };
}
