import { configFromEnv } from "./assistant.mjs";
import { createSupabaseClient } from "../database/supabase.mjs";
import { createAutoscanApiHandler } from "./autoscan_api.mjs";

export function createVercelAutoscanEntrypoint() {
  let handler;
  let initError;
  return async function autoscan(req, res) {
    if (!handler) {
      try {
        const config = configFromEnv();
        handler = createAutoscanApiHandler({ config, supabase: createSupabaseClient(config) });
      } catch (error) { initError = error; }
    }
    if (!handler) {
      console.error("[AutoScan] initialization failed:", initError?.message || "unknown error");
      res.writeHead(500, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify({ status: "configuration_error" }));
      return;
    }
    return handler(req, res);
  };
}