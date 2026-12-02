import test from "node:test";
import assert from "node:assert/strict";
import { createMobileSessionToken } from "./lib/mobile_auth.mjs";
import { createTranscriptionHandler } from "./services/transcription.service.mjs";

const secret = "a-secure-test-session-secret-with-at-least-32-bytes";
const speaker = "123e4567-e89b-42d3-a456-426614174000";
const token = createMobileSessionToken(secret, speaker);

function wav(seconds = 0.1) {
  const samples = 16000 * seconds;
  const dataSize = samples * 2;
  const bytes = Buffer.alloc(44 + dataSize);
  bytes.write("RIFF", 0); bytes.writeUInt32LE(36 + dataSize, 4); bytes.write("WAVE", 8);
  bytes.write("fmt ", 12); bytes.writeUInt32LE(16, 16); bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22); bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28); bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34); bytes.write("data", 36); bytes.writeUInt32LE(dataSize, 40);
  return bytes;
}

function request({ audio = wav(), bearer = token, durationMs = 100 } = {}) {
  const boundary = "robert-test-boundary";
  const prefix = Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.wav"\r\nContent-Type: audio/wav\r\n\r\n`);
  const suffix = Buffer.from(`\r\n--${boundary}--\r\n`);
  const body = Buffer.concat([prefix, audio, suffix]);
  return {
    method: "POST",
    headers: {
      authorization: bearer ? `Bearer ${bearer}` : "",
      "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(body.length),
      "x-audio-duration-ms": String(durationMs),
    },
    async *[Symbol.asyncIterator]() { yield body; },
  };
}

function response() {
  return {
    status: 0,
    headers: {},
    writeHead(status, headers) { this.status = status; this.headers = headers; },
    end(body) { this.body = JSON.parse(body); },
  };
}

test("transcription requires the existing authenticated family session", async () => {
  const handler = createTranscriptionHandler({ config: { mobileSessionSecret: secret, mobileOrigins: [], groqApiKey: "key" } });
  const res = response();
  await handler(request({ bearer: "" }), res);
  assert.equal(res.status, 401);
  assert.equal(res.body.status, "unauthorized");
});

test("missing Groq key returns a safe configuration error", async () => {
  const handler = createTranscriptionHandler({ config: { mobileSessionSecret: secret, mobileOrigins: [] } });
  const res = response();
  await handler(request(), res);
  assert.equal(res.status, 503);
  assert.equal(res.body.status, "transcription_unavailable");
});

test("valid WAV is sent privately to Whisper and only the transcript is returned", async () => {
  let sent;
  const handler = createTranscriptionHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: ["https://robert.example"], groqApiKey: "server-secret" },
    fetchImpl: async (url, options) => {
      sent = { url, options };
      return new Response(JSON.stringify({ text: "Robert, ¿qué temperatura hará mañana?", language: "es", duration: 0.1 }));
    },
  });
  const req = request();
  req.headers.origin = "https://robert.example";
  const res = response();
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    success: true, text: "Robert, ¿qué temperatura hará mañana?", language: "es",
    provider: "groq", model: "whisper-large-v3-turbo",
  });
  assert.equal(res.headers["access-control-allow-origin"], "https://robert.example");
  assert.equal(sent.url, "https://api.groq.com/openai/v1/audio/transcriptions");
  assert.equal(sent.options.headers.authorization, "Bearer server-secret");
  assert.equal(sent.options.body.get("model"), "whisper-large-v3-turbo");
  assert.equal(sent.options.body.get("language"), "es");
});

test("rejects malformed, oversized and over-duration audio before Groq", async () => {
  let requests = 0;
  const handler = createTranscriptionHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [], groqApiKey: "key" },
    fetchImpl: async () => { requests += 1; return new Response("{}"); },
  });
  for (const input of [
    { audio: Buffer.from("not an audio file") },
    { audio: wav(121), durationMs: 100 },
    { durationMs: 120001 },
  ]) {
    const res = response();
    await handler(request(input), res);
    assert.ok(res.status >= 400);
  }
  assert.equal(requests, 0);
});

test("empty and failed Groq responses never become chat text", async () => {
  for (const fetchImpl of [async () => new Response(JSON.stringify({ text: "  " })),
    async () => new Response("{}", { status: 401 })]) {
    const handler = createTranscriptionHandler({
      config: { mobileSessionSecret: secret, mobileOrigins: [], groqApiKey: "key" }, fetchImpl,
    });
    const res = response();
    await handler(request(), res);
    assert.notEqual(res.status, 200);
    assert.equal(res.body.success, false);
  }
});

test("raw ESP32 PCM is wrapped as mono 16 kHz WAV only with explicit format headers", async () => {
  let audioFile;
  const handler = createTranscriptionHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [], groqApiKey: "key" },
    fetchImpl: async (_url, options) => {
      audioFile = options.body.get("file");
      return new Response(JSON.stringify({ text: "consulta" }));
    },
  });
  const pcm = Buffer.alloc(3200);
  const req = {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`, "content-type": "application/octet-stream",
      "content-length": String(pcm.length), "x-audio-format": "pcm_s16le",
      "x-audio-sample-rate": "16000", "x-audio-channels": "1", "x-audio-duration-ms": "100",
    },
    async *[Symbol.asyncIterator]() { yield pcm; },
  };
  const res = response();
  await handler(req, res);
  assert.equal(res.status, 200);
  assert.equal(audioFile.name, "recording.wav");
  const uploaded = Buffer.from(await audioFile.arrayBuffer());
  assert.equal(uploaded.toString("ascii", 0, 4), "RIFF");
  assert.equal(uploaded.readUInt32LE(24), 16000);
  assert.equal(uploaded.readUInt16LE(22), 1);
  assert.equal(uploaded.readUInt16LE(34), 16);
  assert.equal(uploaded.length, 44 + pcm.length);
});

test("valid WebM signature is accepted and an invalid Groq key is handled safely", async () => {
  const boundary = "webm-boundary";
  const webm = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42, 0x82]);
  const body = Buffer.concat([
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="clip.webm"\r\nContent-Type: audio/webm;codecs=opus\r\n\r\n`),
    webm,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  const handler = createTranscriptionHandler({
    config: { mobileSessionSecret: secret, mobileOrigins: [], groqApiKey: "key" },
    fetchImpl: async () => new Response("invalid api key", { status: 401 }),
  });
  const req = {
    ...request(), headers: {
      ...request().headers, "content-type": `multipart/form-data; boundary=${boundary}`,
      "content-length": String(body.length),
    },
    async *[Symbol.asyncIterator]() { yield body; },
  };
  const res = response();
  await handler(req, res);
  assert.equal(res.status, 502);
  assert.equal(res.body.status, "transcription_failed");
});
