import { mobileCorsResponse, verifyMobileSessionToken } from "./mobile_auth.mjs";

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

function unavailable(res, reason, upstreamStatus) {
  console.warn("[TTS]", JSON.stringify({ reason, ...(upstreamStatus ? { upstreamStatus } : {}) }));
  return json(res, reason === "provider_quota" || reason === "local_limit" ? 429 : 503, {
    status: "tts_unavailable", reason,
  });
}

async function readText(req) {
  const limit = 8192;
  let body = req.body;
  if (body === undefined) {
    const chunks = [];
    let size = 0;
    for await (const chunk of req) {
      size += Buffer.byteLength(chunk);
      if (size > limit) return null;
      chunks.push(Buffer.from(chunk));
    }
    body = Buffer.concat(chunks).toString("utf8");
  }
  if (Buffer.isBuffer(body) || typeof body === "string") {
    if (Buffer.byteLength(body) > limit) return null;
    try { body = JSON.parse(body.toString()); } catch { return null; }
  }
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  return text && text.length <= 1800 ? text : null;
}

function wavFromAudio(data, mimeType) {
  const bytes = Buffer.from(data, "base64");
  if (bytes.length < 2 || bytes.length > 12_000_000) throw new Error("Invalid audio");
  if (bytes.toString("ascii", 0, 4) === "RIFF") return bytes;
  if (!/audio\/(?:l16|pcm|x-pcm|raw)/i.test(mimeType)) throw new Error("Unsupported audio");
  const rate = Number(mimeType.match(/(?:rate|sample_rate)=(\d+)/i)?.[1] || 24000);
  if (rate < 8000 || rate > 96000 || bytes.length % 2) throw new Error("Invalid PCM");
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + bytes.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes.length, 40);
  return Buffer.concat([header, bytes]);
}

export function createTtsHandler({ config, redis, fetchImpl = fetch, clock = () => new Date() }) {
  return async (req, res) => {
    res = mobileCorsResponse(req, res, config);
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (req.method !== "POST") return json(res, 405, { status: "method_not_allowed" });
    const auth = req.headers?.authorization || "";
    const session = verifyMobileSessionToken(config.mobileSessionSecret, auth.startsWith("Bearer ") ? auth.slice(7) : "", clock());
    if (!session) return json(res, 401, { status: "unauthorized" });
    const text = await readText(req).catch(() => null);
    if (!text) return json(res, 400, { status: "invalid_text" });
    if (!config.geminiApiKey || !redis) return unavailable(res, "configuration");
    try {
      const day = clock().toISOString().slice(0, 10);
      if (!await redis.allowDailyRequest(`tts:daily:${session.speakerId}:${day}`, 80, 172800)) {
        return unavailable(res, "local_limit");
      }
      const response = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": config.geminiApiKey },
        signal: AbortSignal.timeout(30000),
        body: JSON.stringify({
          model: "gemini-3.8-flash-tts",
          input: [{ type: "user_input", content: [{
            type: "text", text,
            annotations: [{ type: "speech_metadata", style: "Warm, friendly and natural. Speak Spanish with a gentle Argentine Rioplatense accent. Conversational pace, clear pauses, restrained expression. Read the text verbatim." }],
          }] }],
          response_format: { type: "audio" },
          generation_config: { speech_config: [{ voice: "Puck" }] },
        }),
      });
      if (!response.ok) {
        const reason = response.status === 429 ? "provider_quota"
          : [401, 403].includes(response.status) ? "provider_auth"
          : response.status === 404 ? "model_unavailable"
          : response.status === 400 ? "provider_request" : "provider_error";
        return unavailable(res, reason, response.status);
      }
      const result = await response.json();
      const audio = (result.steps || []).filter(step => step.type === "model_output")
        .flatMap(step => step.content || []).filter(item => item.type === "audio" && item.data).at(-1);
      if (!audio) return unavailable(res, "invalid_audio");
      let wav;
      try { wav = wavFromAudio(audio.data, audio.mime_type || audio.mimeType || "audio/pcm;rate=24000"); }
      catch { return unavailable(res, "invalid_audio"); }
      res.writeHead(200, { "content-type": "audio/wav", "cache-control": "no-store" });
      res.end(wav);
    } catch (error) {
      return unavailable(res, ["TimeoutError", "AbortError"].includes(error?.name) ? "timeout" : "connection");
    }
  };
}
