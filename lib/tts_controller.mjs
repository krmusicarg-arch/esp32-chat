import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { EdgeTTS } from "node-edge-tts";
import { mobileCorsResponse, verifyMobileSessionToken } from "./mobile_auth.mjs";

export function edgeTtsConfig(env = process.env) {
  const voice = (value, fallback) => /^[a-z]{2}-[A-Z]{2}-[A-Za-z]+Neural$/.test(value || "") ? value : fallback;
  const percent = (value, fallback) => /^[+-](?:[0-9]|[1-9][0-9]|100)%$/.test(value || "") ? value : fallback;
  const pitch = (value, fallback) => /^[+-]\d+(?:\.\d+)?Hz$/.test(value || "") ? value : fallback;
  const timeout = Number(env.EDGE_TTS_TIMEOUT_MS);
  return {
    enabled: env.TTS_ENABLED !== "false",
    voice: voice(env.EDGE_TTS_VOICE, "es-CO-GonzaloNeural"),
    alternateVoice: voice(env.EDGE_TTS_ALTERNATE_VOICE, "es-AR-TomasNeural"),
    rate: percent(env.EDGE_TTS_RATE, "-5%"),
    pitch: pitch(env.EDGE_TTS_PITCH, "+0Hz"),
    volume: percent(env.EDGE_TTS_VOLUME, "+0%"),
    language: (voice(env.EDGE_TTS_VOICE, "es-CO-GonzaloNeural").match(/^[a-z]{2}-[A-Z]{2}/) || ["es-CO"])[0],
    timeout: Number.isFinite(timeout) && timeout >= 2000 && timeout <= 25000 ? Math.floor(timeout) : 12000,
  };
}

function json(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

async function readRequestBody(req) {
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
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const text = typeof body.text === "string" ? body.text.trim() : "";
  return text && text.length <= 1800 ? { text, device: body.device } : null;
}

export async function synthesize(text, voice, settings, timeout) {
  const language = voice.match(/^[a-z]{2}-[A-Z]{2}/)?.[0] || settings.language || "es-CO";
  const engine = new EdgeTTS({
    voice, lang: language, rate: settings.rate, pitch: settings.pitch, volume: settings.volume,
    outputFormat: "audio-24khz-48kbitrate-mono-mp3", timeout, saveSubtitles: false,
  });
  const chunks = [];
  let size = 0;
  for await (const chunk of engine.streamAudio(text)) {
    if (!Buffer.isBuffer(chunk)) continue;
    size += chunk.length;
    if (size > 4_000_000) throw new Error("audio_size");
    chunks.push(chunk);
  }
  if (!size) throw new Error("empty_audio");
  return Buffer.concat(chunks);
}

export function createTtsHandler({
  config, redis, settings = edgeTtsConfig(), synthesizeImpl = synthesize,
  clock = () => new Date(), log = console.info,
}) {
  const inflight = new Map();
  async function generate(text) {
    const started = performance.now();
    const voices = [...new Set([settings.voice, settings.alternateVoice])];
    let lastError = "edge_error";
    for (const voice of voices) {
      const remaining = settings.timeout - Math.ceil(performance.now() - started);
      if (remaining < 500) { lastError = "edge_timeout"; break; }
      const attemptTimeout = voice === voices[0] && voices.length > 1
        ? Math.max(500, Math.floor(remaining * 0.65)) : remaining;
      try {
        const audio = await synthesizeImpl(text, voice, settings, attemptTimeout);
        return { audio, voice, elapsedMs: Math.round(performance.now() - started) };
      } catch (error) {
        lastError = /timeout|timed out/i.test(error?.message || "") ? "edge_timeout" : "edge_error";
      }
    }
    throw Object.assign(new Error(lastError), { reason: lastError, elapsedMs: Math.round(performance.now() - started) });
  }
  return async (req, res) => {
    const requestStarted = performance.now();
    res = mobileCorsResponse(req, res, config);
    if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }
    if (req.method !== "POST") return json(res, 405, { status: "method_not_allowed" });
    const auth = req.headers?.authorization || "";
    const session = verifyMobileSessionToken(config.mobileSessionSecret, auth.startsWith("Bearer ") ? auth.slice(7) : "", clock());
    if (!session) return json(res, 401, { status: "unauthorized" });
    if (!settings.enabled) return json(res, 200, { status: "tts_disabled" });
    const payload = await readRequestBody(req).catch(() => null);
    if (!payload) return json(res, 400, { status: "invalid_text" });
    const { text } = payload;
    const device = ["android", "windows", "ios", "other"].includes(payload.device) ? payload.device : "unknown";
    try {
      if (redis) {
        const day = clock().toISOString().slice(0, 10);
        if (!await redis.allowDailyRequest(`tts:daily:${session.speakerId}:${day}`, 80, 172800)) {
          log("[TTS]", JSON.stringify({ engine: "DEVICE_TTS", reason: "local_limit", device }));
          return json(res, 429, { status: "tts_unavailable", reason: "local_limit" });
        }
      }
      const key = createHash("sha256").update(text).digest("hex");
      let pending = inflight.get(key);
      if (!pending) {
        pending = generate(text).finally(() => inflight.delete(key));
        inflight.set(key, pending);
      }
      const result = await pending;
      log("[TTS]", JSON.stringify({ engine: "EDGE_TTS", voice: result.voice, elapsedMs: result.elapsedMs, deliveryMs: Math.round(performance.now() - requestStarted), format: "audio/mpeg", device }));
      res.writeHead(200, { "content-type": "audio/mpeg", "cache-control": "no-store" });
      return res.end(result.audio);
    } catch (error) {
      const reason = error.reason || "service_error";
      log("[TTS]", JSON.stringify({ engine: "DEVICE_TTS", reason, elapsedMs: error.elapsedMs, device }));
      return json(res, 503, { status: "tts_unavailable", reason });
    }
  };
}
