import test from "node:test";
import assert from "node:assert/strict";
import { createTtsHandler, edgeTtsConfig } from "./lib/tts_controller.mjs";
import { createMobileSessionToken } from "./lib/mobile_auth.mjs";

const secret = "tts-test-secret-with-at-least-thirty-two-bytes";
const speaker = "123e4567-e89b-42d3-a456-426614174000";
const token = createMobileSessionToken(secret, speaker);
const settings = {
  enabled: true, voice: "es-CO-GonzaloNeural", alternateVoice: "es-AR-TomasNeural",
  language: "es-CO", rate: "-5%", pitch: "+0Hz", volume: "+0%", timeout: 2500,
};

function call(handler, body = { text: "Dale, nos vemos esta noche.", device: "windows" }) {
  let result;
  const req = { method: "POST", headers: { authorization: `Bearer ${token}` }, body };
  const res = {
    writeHead(status, headers = {}) { result = { status, headers }; },
    end(data) { result.data = data; },
  };
  return Promise.resolve(handler(req, res)).then(() => result);
}

test("serves Edge MP3 with authentication and reports delivery details", async () => {
  const logs = [];
  let synthesisArgs;
  const handler = createTtsHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [] },
    settings, redis: { allowDailyRequest: async () => true },
    synthesizeImpl: async (...args) => { synthesisArgs = args; return Buffer.from("fake-mp3"); },
    log: (...entry) => logs.push(entry),
  });
  const result = await call(handler);
  assert.equal(result.status, 200);
  assert.equal(result.headers["content-type"], "audio/mpeg");
  assert.equal(result.data.toString(), "fake-mp3");
  assert.equal(synthesisArgs[1], "es-CO-GonzaloNeural");
  assert.equal(synthesisArgs[2].language, "es-CO");
  assert.equal(synthesisArgs[2].rate, "-5%");
  assert.equal(synthesisArgs[2].pitch, "+0Hz");
  assert.equal(synthesisArgs[2].volume, "+0%");
  assert.match(logs[0][1], /EDGE_TTS/);
  assert.match(logs[0][1], /windows/);
});

test("tries the Argentine alternate voice after primary synthesis fails", async () => {
  const voices = [];
  const handler = createTtsHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [] }, settings,
    synthesizeImpl: async (_text, voice) => {
      voices.push(voice);
      if (voice === settings.voice) throw new Error("connection failed");
      return Buffer.from("alternate");
    },
  });
  const result = await call(handler);
  assert.equal(result.status, 200);
  assert.deepEqual(voices, [settings.voice, settings.alternateVoice]);
});

test("shares one in-flight synthesis for simultaneous duplicate texts", async () => {
  let calls = 0;
  let resolve;
  const synthesis = new Promise((done) => { resolve = done; });
  const handler = createTtsHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [] }, settings,
    synthesizeImpl: async () => { calls += 1; return synthesis; },
  });
  const first = call(handler);
  const second = call(handler);
  await new Promise((done) => setImmediate(done));
  assert.equal(calls, 1);
  resolve(Buffer.from("shared"));
  const [a, b] = await Promise.all([first, second]);
  assert.equal(a.data.toString(), "shared");
  assert.equal(b.data.toString(), "shared");
});

test("returns an error for browser fallback when both Edge voices fail", async () => {
  const handler = createTtsHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [] }, settings,
    synthesizeImpl: async () => { throw new Error("service unavailable"); },
  });
  const result = await call(handler);
  assert.equal(result.status, 503);
  assert.deepEqual(JSON.parse(result.data), { status: "tts_unavailable", reason: "edge_error" });
});

test("validates voice and timeout settings from environment", () => {
  assert.deepEqual(edgeTtsConfig({
    EDGE_TTS_VOICE: "es-CO-GonzaloNeural", EDGE_TTS_ALTERNATE_VOICE: "invalid",
    EDGE_TTS_TIMEOUT_MS: "7000", EDGE_TTS_RATE: "-5%", EDGE_TTS_PITCH: "+0Hz",
    TTS_ENABLED: "false",
  }), {
    enabled: false, voice: "es-CO-GonzaloNeural", alternateVoice: "es-AR-TomasNeural",
    rate: "-5%", pitch: "+0Hz", volume: "+0%", language: "es-CO", timeout: 7000,
  });
});
