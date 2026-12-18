import { createServer } from "node:http";
import { configFromEnv, createChatHandler } from "./lib/assistant.mjs";
import { createUpstashStore } from "./lib/redis_store.mjs";
import { createSupabaseClient } from "./database/supabase.mjs";
import { createFamilyApiHandler } from "./lib/family_api.mjs";
import { createMobileSessionHandler } from "./lib/mobile_auth.mjs";
import { createWeatherHandler } from "./lib/weather_controller.mjs";
import { createExpensesApi } from "./lib/expenses_api.mjs";
import { createReadApiHandler } from "./lib/read_api.mjs";
import { createAutoscanApiHandler } from "./lib/autoscan_api.mjs";
import { createWeatherSummary } from "./services/weather_service.mjs";
import { createFamilyMessagesApiHandler } from "./lib/family_messages_api.mjs";
import entornoHandler from "./api/entorno.mjs";
import telegramWebhookHandler from "./api/telegram/webhook.mjs";
import { createTranscriptionHandler } from "./services/transcription.service.mjs";
import { createTtsHandler } from "./lib/tts_controller.mjs";

try {
  if (typeof process.loadEnvFile === "function") {
    process.loadEnvFile();
  }
} catch {
  // .env no existe o el entorno ya tiene las variables
}

const config = configFromEnv();
const supabase = createSupabaseClient(config);
const handler = createChatHandler({
  config,
  redis: createUpstashStore(config),
  supabase,
});
const familyApiHandler = createFamilyApiHandler({
  config,
  supabase,
});
const mobileSessionHandler = createMobileSessionHandler({ config, supabase });
const transcriptionHandler = createTranscriptionHandler({ config });
const familyMessagesHandler = createFamilyMessagesApiHandler({ config, supabase });
const weatherHandler = createWeatherHandler({ config });
const ttsHandler = createTtsHandler({ config, redis: createUpstashStore(config) });
const expensesHandler = createExpensesApi({ config, supabase });
const readApiHandler = createReadApiHandler({
  config,
  supabase,
  weatherSummary: createWeatherSummary(),
});
const autoscanApiHandler = createAutoscanApiHandler({ config, supabase });
const READ_API_PATHS = [
  "/conversations",
  "/conversations/messages",
  "/tasks",
  "/reminders",
  "/agenda",
  "/calendar",
];

const server = createServer((req, res) => {
  const pathname = new URL(req.url || "/", "http://localhost").pathname;
  const familyPath = pathname.startsWith("/api/") ? pathname.slice(4) : pathname;
  if (req.method === "GET" && req.url === "/health") {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "ok" }));
    return;
  }
  if (familyPath === "/mobile/session") {
    mobileSessionHandler(req, res);
    return;
  }
  if (familyPath === "/transcribe") {
    transcriptionHandler(req, res);
    return;
  }
  if (familyPath === "/family-messages") {
    familyMessagesHandler(req, res);
    return;
  }
  if (familyPath === "/telegram/webhook") {
    telegramWebhookHandler(req, res);
    return;
  }
  if (familyPath.startsWith("/autoscan/")) {
    autoscanApiHandler(req, res);
    return;
  }
  if (familyPath === "/expenses" || familyPath.startsWith("/expenses/")) {
    expensesHandler(req, res);
    return;
  }
  if (familyPath === "/weather") {
    weatherHandler(req, res);
    return;
  }
  if (familyPath === "/tts") {
    ttsHandler(req, res);
    return;
  }
  if (familyPath === "/entorno") {
    entornoHandler(req, res);
    return;
  }
  if (READ_API_PATHS.includes(familyPath)) {
    readApiHandler(req, res);
    return;
  }
  if (["/members", "/notifications/pending", "/notifications/ack"].includes(familyPath)) {
    familyApiHandler(req, res);
    return;
  }
  if (familyPath !== "/chat") {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ status: "not_found", answer: "Ruta no encontrada." }));
    return;
  }
  handler(req, res);
});

const port = Number(process.env.PORT || 8787);
const host = process.env.HOST || "0.0.0.0";
server.listen(port, host, () => {
  console.log(`[Backend] listening on http://${host}:${port}`);
});
