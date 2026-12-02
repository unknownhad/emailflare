export function base64(bytes: Uint8Array) {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 8192) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 8192));
  }
  return btoa(binary);
}

function truncateWellFormed(value: string, maxCodePoints: number) {
  let result = "";
  for (let index = 0, count = 0; index < value.length && count < maxCodePoints; index++, count++) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += value.slice(index, index + 2);
        index++;
      } else {
        result += "\ufffd";
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      result += "\ufffd";
    } else {
      result += value[index];
    }
  }
  return result;
}

export function safeFilename(filename: string, maxCodePoints = 180, fallback = "attachment") {
  const cleaned = filename.replace(/[\r\n"\\/\x00-\x1f\x7f]/g, "_");
  return truncateWellFormed(cleaned, maxCodePoints) || fallback;
}
