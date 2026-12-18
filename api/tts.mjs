import { configFromEnv } from "../lib/assistant.mjs";
import { createUpstashStore } from "../lib/redis_store.mjs";
import { createTtsHandler } from "../lib/tts_controller.mjs";

export const maxDuration = 60;
let handler;
export default async function tts(req, res) {
  if (!handler) {
    try {
      const config = configFromEnv();
      handler = createTtsHandler({ config, redis: createUpstashStore(config) });
    } catch {
      res.writeHead(503, { "content-type": "application/json", "cache-control": "no-store" });
      return res.end(JSON.stringify({ status: "tts_unavailable" }));
    }
  }
  return handler(req, res);
}
