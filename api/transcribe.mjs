import { createTranscriptionHandler } from "../services/transcription.service.mjs";
import { configFromEnv } from "../lib/assistant.mjs";

export const maxDuration = 60;
export const config = { api: { bodyParser: false } };

let handler;
export default async function transcribe(req, res) {
  if (!handler) {
    try {
      handler = createTranscriptionHandler({ config: configFromEnv() });
    } catch {
      res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ success: false, status: "configuration_error" }));
      return;
    }
  }
  return handler(req, res);
}
