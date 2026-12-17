// The same size and signature check runs both before publication and before playback.
// It validates the container signature only. A decoder can still reject the recording.
export function isClip(value: string): boolean {
  if (typeof value !== "string" || value.length > 413_360) return false;
  const header = /^data:audio\/(mpeg|mp4|aac|ogg|webm|wav|x-wav|x-m4a|m4a|mp3|flac);base64,/i.exec(
    value,
  );
  if (!header) return false;
  const payload = value.slice(header[0].length);
  if (
    payload.length % 4 !== 0 ||
    payload.length > 413_336 ||
    !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)
  )
    return false;
  const bytes = Buffer.from(payload, "base64");
  if (bytes.length < 8 || bytes.length > 310_000 || bytes.toString("base64") !== payload)
    return false;
  const startsWith = (magic: string, offset = 0) => bytes.indexOf(magic, offset) === offset;
  const second = bytes[1]!;
  switch (header[1]?.toLowerCase()) {
    case "wav":
    case "x-wav":
      return startsWith("RIFF") && startsWith("WAVE", 8);
    case "mp4":
    case "m4a":
    case "x-m4a":
      return startsWith("ftyp", 4) && bytes.length >= 12;
    case "ogg":
      return startsWith("OggS") && bytes[4] === 0;
    case "flac":
      return startsWith("fLaC");
    case "webm":
      return bytes.readUInt32BE(0) === 0x1a45dfa3 && bytes.subarray(0, 256).includes("webm");
    case "aac":
      return startsWith("ADIF") || (bytes[0] === 255 && (second & 246) === 240);
    case "mp3":
    case "mpeg":
      return (
        startsWith("ID3") || (bytes[0] === 255 && (second & 224) === 224 && (second & 6) !== 0)
      );
    default:
      return false;
  }
}
