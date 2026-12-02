import { verifyMobileSessionToken } from "../lib/mobile_auth.mjs";

// Leave headroom under Vercel Functions' 4.5 MB incoming request limit.
export const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
export const MAX_AUDIO_DURATION_SECONDS = 120;
const GROQ_MODEL = "whisper-large-v3-turbo";
const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";
const MIME_EXTENSIONS = new Map([
  ["audio/webm", "webm"], ["audio/wav", "wav"], ["audio/x-wav", "wav"],
  ["audio/ogg", "ogg"], ["audio/mp4", "m4a"], ["audio/mpeg", "mp3"],
  ["audio/mp3", "mp3"], ["audio/flac", "flac"], ["audio/x-flac", "flac"],
  ["audio/mpga", "mpga"], ["audio/mpeg3", "mp3"],
]);

function fail(status, code) {
  const error = new Error(code);
  error.status = status;
  return error;
}

function mimeForBytes(bytes) {
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF"
      && bytes.toString("ascii", 8, 12) === "WAVE") return "audio/wav";
  if (bytes.length >= 4 && bytes.toString("ascii", 0, 4) === "fLaC") return "audio/flac";
  if (bytes.length >= 4 && bytes.toString("ascii", 0, 4) === "OggS") return "audio/ogg";
  if (bytes.length >= 4 && bytes.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return "audio/webm";
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp") return "audio/mp4";
  if (bytes.length >= 3 && bytes.toString("ascii", 0, 3) === "ID3") return "audio/mpeg";
  if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) return "audio/mpeg";
  return null;
}

function wavDuration(bytes) {
  if (mimeForBytes(bytes) !== "audio/wav" || bytes.length < 44) return null;
  if (bytes.readUInt32LE(4) !== bytes.length - 8) return null;
  let offset = 12;
  let byteRate = 0;
  let dataLength = 0;
  while (offset + 8 <= bytes.length) {
    const id = bytes.toString("ascii", offset, offset + 4);
    const length = bytes.readUInt32LE(offset + 4);
    const start = offset + 8;
    if (start + length > bytes.length) return null;
    if (id === "fmt " && length >= 16) {
      const format = bytes.readUInt16LE(start);
      const channels = bytes.readUInt16LE(start + 2);
      const rate = bytes.readUInt32LE(start + 4);
      const bits = bytes.readUInt16LE(start + 14);
      byteRate = bytes.readUInt32LE(start + 8);
      if (format !== 1 || channels < 1 || channels > 2 || rate < 8000 || rate > 48000
          || ![8, 16, 24, 32].includes(bits) || byteRate !== rate * channels * bits / 8) return null;
    }
    if (id === "data") dataLength = length;
    offset = start + length + (length % 2);
  }
  return byteRate && dataLength ? dataLength / byteRate : null;
}

function wrapPcmAsWav(pcm) {
  if (!pcm.length || pcm.length % 2) throw fail(400, "invalid_audio");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0); header.writeUInt32LE(36 + pcm.length, 4); header.write("WAVE", 8);
  header.write("fmt ", 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22); header.writeUInt32LE(16000, 24); header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write("data", 36); header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function readRequest(req, maxBytes) {
  if (req.body !== undefined) {
    const body = Buffer.isBuffer(req.body) ? req.body
      : typeof req.body === "string" ? Buffer.from(req.body) : null;
    if (!body) throw fail(400, "invalid_audio");
    if (body.length > maxBytes) throw fail(413, "audio_too_large");
    return body;
  }
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > maxBytes) throw fail(413, "audio_too_large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function extractAudio(body, contentType, headers = {}) {
  if (/^application\/octet-stream\s*(?:;|$)/i.test(contentType || "")) {
    if (headers["x-audio-format"] !== "pcm_s16le"
        || headers["x-audio-sample-rate"] !== "16000"
        || headers["x-audio-channels"] !== "1") throw fail(415, "unsupported_audio_format");
    const bytes = wrapPcmAsWav(body);
    return { bytes, mime: "audio/wav" };
  }
  const match = /^multipart\/form-data\s*;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(contentType || "");
  if (!match) throw fail(400, "multipart_required");
  const boundary = Buffer.from(`--${match[1] || match[2]}`);
  let cursor = 0;
  while (cursor < body.length) {
    const start = body.indexOf(boundary, cursor);
    if (start < 0) break;
    let headerStart = start + boundary.length;
    if (body.subarray(headerStart, headerStart + 2).toString() === "--") break;
    if (body.subarray(headerStart, headerStart + 2).toString() === "\r\n") headerStart += 2;
    const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), headerStart);
    if (headerEnd < 0) throw fail(400, "invalid_audio");
    const headers = body.toString("latin1", headerStart, headerEnd);
    const next = body.indexOf(boundary, headerEnd + 4);
    if (next < 0) throw fail(400, "invalid_audio");
    const disposition = /content-disposition:\s*form-data;[^\r\n]*name="(?:file|audio)"/i.test(headers);
    if (disposition) {
      const part = body.subarray(headerEnd + 4, next - 2);
      if (!part.length) throw fail(400, "invalid_audio");
      if (part.length > MAX_AUDIO_BYTES) throw fail(413, "audio_too_large");
      const declaredMime = /^content-type:\s*([^\r\n]+)/im.exec(headers)?.[1]
        ?.split(";", 1)[0].trim().toLowerCase();
      const actualMime = mimeForBytes(part);
      if (!actualMime || !MIME_EXTENSIONS.has(actualMime)
          || (declaredMime && declaredMime !== "application/octet-stream"
            && declaredMime !== actualMime
            && !(declaredMime === "audio/x-wav" && actualMime === "audio/wav")
            && !(declaredMime === "audio/mp3" && actualMime === "audio/mpeg"))) {
        throw fail(415, "unsupported_audio_format");
      }
      return { bytes: part, mime: actualMime };
    }
    cursor = next;
  }
  throw fail(400, "audio_required");
}

export function createTranscriptionHandler({ config, fetchImpl = fetch }) {
  return async (req, res) => {
    res = mobileCorsResponse(req, res, config);
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (req.method !== "POST") return json(res, 405, "method_not_allowed");
    const token = req.headers?.authorization?.startsWith("Bearer ")
      ? req.headers.authorization.slice(7) : "";
    if (!verifyMobileSessionToken(config.mobileSessionSecret, token)) {
      return json(res, 401, "unauthorized");
    }
    if (!config.groqApiKey) return json(res, 503, "transcription_unavailable");

    try {
      const declaredLength = Number(req.headers?.["content-length"]);
      if (declaredLength > MAX_AUDIO_BYTES + 64 * 1024) throw fail(413, "audio_too_large");
      const rawPcm = /^application\/octet-stream\s*(?:;|$)/i.test(req.headers?.["content-type"] || "");
      const body = await readRequest(req, rawPcm ? MAX_AUDIO_BYTES - 44 : MAX_AUDIO_BYTES + 64 * 1024);
      const { bytes, mime } = extractAudio(body, req.headers?.["content-type"], req.headers);
      if (bytes.length > MAX_AUDIO_BYTES) throw fail(413, "audio_too_large");
      const duration = wavDuration(bytes);
      if (mime === "audio/wav" && duration === null) throw fail(415, "invalid_audio");
      if (duration !== null && (duration < 0.01 || duration > MAX_AUDIO_DURATION_SECONDS)) {
        throw fail(413, "audio_duration_exceeded");
      }
      const durationHint = Number(req.headers?.["x-audio-duration-ms"]);
      if (Number.isFinite(durationHint) && durationHint > MAX_AUDIO_DURATION_SECONDS * 1000) {
        throw fail(413, "audio_duration_exceeded");
      }

      const form = new FormData();
      form.append("file", new Blob([bytes], { type: mime }), `recording.${MIME_EXTENSIONS.get(mime)}`);
      form.append("model", GROQ_MODEL);
      form.append("language", "es");
      form.append("response_format", "verbose_json");
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 45_000);
      let response;
      try {
        response = await fetchImpl(GROQ_URL, {
          method: "POST",
          headers: { authorization: `Bearer ${config.groqApiKey}` },
          body: form,
          signal: controller.signal,
        });
      } catch (error) {
        throw fail(502, error.name === "AbortError" ? "transcription_timeout" : "transcription_failed");
      } finally {
        clearTimeout(timeout);
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        throw fail(response.status === 429 ? 503 : 502, "transcription_failed");
      }
      const result = await response.json().catch(() => null);
      const text = typeof result?.text === "string" ? result.text.trim() : "";
      if (Number.isFinite(result?.duration) && result.duration > MAX_AUDIO_DURATION_SECONDS) {
        throw fail(413, "audio_duration_exceeded");
      }
      if (!text) throw fail(422, "empty_transcription");
      return json(res, 200, null, {
        success: true, text, language: "es",
        provider: "groq", model: GROQ_MODEL,
      });
    } catch (error) {
      if (error.status) return json(res, error.status, error.message);
      return json(res, 502, "transcription_failed");
    }
  };
}

function json(res, status, error, payload = null) {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
  });
  res.end(JSON.stringify(payload || { success: false, status: error }));
}

function mobileCorsResponse(req, res, config) {
  const origin = req.headers?.origin;
  const allowed = config.mobileOrigins || [];
  const headers = {
    "cache-control": "no-store",
    vary: "Origin",
    ...(origin && allowed.includes(origin) ? {
      "access-control-allow-origin": origin,
      "access-control-allow-methods": "POST, OPTIONS",
      "access-control-allow-headers": "Authorization, Content-Type, X-Audio-Duration-Ms, X-Audio-Format, X-Audio-Sample-Rate, X-Audio-Channels",
      "access-control-max-age": "600",
    } : {}),
  };
  return {
    writeHead(status, extra = {}) { res.writeHead(status, { ...headers, ...extra }); },
    end(value) { res.end(value); },
  };
}
