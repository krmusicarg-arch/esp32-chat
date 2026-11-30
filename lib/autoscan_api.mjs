import { timingSafeEqual } from "node:crypto";
import { mobileCorsResponse, verifyMobileSessionToken } from "./mobile_auth.mjs";
import { assertActiveDevice, deviceTokenMatches } from "../services/family.service.mjs";
import {
  getAutoscanAgents, getAutoscanDetail, getAutoscanLatest, getAutoscanMeasurements,
  getAutoscanReport, getAutoscanDtcs, getAutoscanVehicle, queryAutoscanScans,
  listAutoscanVehicles,
} from "./autoscan_service.mjs";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/i;
const MAX_BODY = 1_500_000;
const REQUIRED_AGENTS = ["obd-data-analyst", "engine-diagnostic", "vehicle-telemetry", "fuel-mileage", "maintenance-advisor", "diagnostic-coordinator"];

function respond(res, status, payload) {
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
  res.end(JSON.stringify(payload));
}

function tokenMatches(expected, provided) {
  if (typeof expected !== "string" || Buffer.byteLength(expected) < 32
      || typeof provided !== "string" || Buffer.byteLength(provided) > 512) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isoDate(value) {
  return typeof value === "string" && value.length <= 40 && !Number.isNaN(Date.parse(value));
}

function safeFileReference(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 180
    && value === value.split(/[\\/]/).at(-1) && !value.includes(":") && !/[\u0000-\u001f]/.test(value);
}

async function readBody(req) {
  if (req.body !== undefined) {
    let body;
    try { body = typeof req.body === "string" || Buffer.isBuffer(req.body) ? JSON.parse(req.body.toString()) : req.body; }
    catch { throw Object.assign(new Error("invalid_json"), { status: 400 }); }
    if (Buffer.byteLength(JSON.stringify(body)) > MAX_BODY) throw Object.assign(new Error("body_too_large"), { status: 413 });
    return body;
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("body_too_large"), { status: 413 });
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("invalid_json"), { status: 400 }); }
}

function isFiniteJson(value, depth = 0) {
  if (depth > 24) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.length <= 10_000 && value.every((item) => isFiniteJson(item, depth + 1));
  if (typeof value === "object") return Object.values(value).every((item) => isFiniteJson(item, depth + 1));
  return false;
}

function validPayload(body) {
  if (!body || typeof body !== "object" || Array.isArray(body) || !isFiniteJson(body)
      || Object.keys(body).some((key) => /^(?:command|cmd|executable|script|local_path|file_path|path)$/i.test(key))
      || !UUID.test(body.scan_id || "") || !HASH.test(body.content_sha256 || "")
      || !body.vehicle || typeof body.vehicle !== "object" || Array.isArray(body.vehicle)
      || !((typeof (body.vehicle.vehicle_key || body.vehicle.vin) === "string"
        && (body.vehicle.vehicle_key || body.vehicle.vin).trim())
        || ((body.vehicle.make || body.vehicle.marca) && (body.vehicle.model || body.vehicle.modelo)))
      || !body.scan || typeof body.scan !== "object" || Array.isArray(body.scan)
      || !Number.isFinite(Number(body.scan.duration_s)) || Number(body.scan.duration_s) < 0
      || !Number.isInteger(Number(body.scan.sample_count)) || Number(body.scan.sample_count) < 0
      || (body.scan.started_at != null && body.scan.started_at !== "" && !isoDate(body.scan.started_at))
      || (body.scan.generated_at != null && body.scan.generated_at !== "" && !isoDate(body.scan.generated_at))
      || !body.source_files || !safeFileReference(body.source_files.json) || !safeFileReference(body.source_files.csv)
      || !body.metrics || typeof body.metrics !== "object" || Array.isArray(body.metrics)
      || !Array.isArray(body.dtcs) || body.dtcs.length > 500
      || body.dtcs.some((item) => !((typeof item === "string" && /^[A-Z][0-9A-F]{4}$/i.test(item))
        || (item && typeof item === "object" && /^[A-Z][0-9A-F]{4}$/i.test(item.code || ""))))
      || !Array.isArray(body.agent_runs) || body.agent_runs.length > 6
      || body.agent_runs.some((run) => !run || typeof run !== "object" || !UUID.test(run.run_id || "")
        || typeof run.agent_name !== "string" || run.agent_name.length > 80
        || typeof run.agent_id !== "string" || run.agent_id.length > 120
        || typeof run.status !== "string" || run.status.length > 80
        || typeof run.input !== "string" || run.input.length > 250_000
        || typeof run.response !== "string" || run.response.length > 250_000
        || (run.duration_s != null && (!Number.isFinite(Number(run.duration_s)) || Number(run.duration_s) < 0))
        || (run.started_at && !isoDate(run.started_at)) || (run.finished_at && !isoDate(run.finished_at)))
      || !body.report || typeof body.report !== "object" || Array.isArray(body.report)
      || !["complete", "incomplete", "failed"].includes(body.processing_status)
      || !["complete", "incomplete", "failed"].includes(body.report.status)
      || typeof body.report_markdown !== "string" || body.report_markdown.length > 250_000) return false;
  for (const key of ["maintenance_records", "fuel_events"]) {
    if (body[key] != null && (!Array.isArray(body[key]) || body[key].length > 200
        || body[key].some((item) => !item || typeof item !== "object" || Array.isArray(item)))) return false;
  }
  if (body.processing_status === "complete") {
    const names = new Set(body.agent_runs.filter((run) => run.status === "ok" && run.response.trim()).map((run) => run.agent_name));
    if (REQUIRED_AGENTS.some((name) => !names.has(name)) || body.report.status !== "complete"
        || typeof body.report.coordinator?.response !== "string" || !body.report.coordinator.response.trim()) return false;
  }
  return true;
}
function bearer(req) {
  const value = req.headers?.authorization || "";
  return value.startsWith("Bearer ") ? value.slice(7) : "";
}

function parseLimit(value, fallback, max = 100) {
  const number = Number.parseInt(value || "", 10);
  return Math.min(Math.max(Number.isFinite(number) ? number : fallback, 1), max);
}

function parseOffset(value) {
  return Math.min(Math.max(Number.parseInt(value || "0", 10) || 0, 0), 100_000);
}

function route(pathname) {
  return pathname.replace(/^\/api(?=\/)/, "").replace(/\/$/, "") || "/";
}

export function createAutoscanApiHandler({ config, supabase }) {
  return async function autoscanApi(req, res) {
    res = mobileCorsResponse(req, res, config, "GET, POST, OPTIONS");
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    const token = bearer(req);
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = route(url.pathname);
    const isIngest = req.method === "POST" && pathname === "/autoscan/scans";
    const mobile = verifyMobileSessionToken(config.mobileSessionSecret, token);
    const device = deviceTokenMatches(config.deviceToken, token);
    if (isIngest) {
      if (!config.autoscanApiToken) return respond(res, 503, { status: "autoscan_ingest_not_configured" });
      if (!tokenMatches(config.autoscanApiToken, token)) return respond(res, 401, { status: "unauthorized" });
    } else if (!mobile && !device) {
      return respond(res, 401, { status: "unauthorized" });
    }
    if (!supabase) return respond(res, 503, { status: "autoscan_storage_error" });
    const ownerId = isIngest ? config.familyMemberId : (mobile?.speakerId || config.familyMemberId);
    if (!ownerId || !UUID.test(ownerId)) return respond(res, 503, { status: "autoscan_owner_unconfigured" });

    try {
      if (isIngest) {
        const contentType = req.headers?.["content-type"] || "";
        if (contentType && !contentType.toLowerCase().startsWith("application/json")) return respond(res, 415, { status: "json_required" });
        if (config.deviceId) await assertActiveDevice(supabase, config.deviceId);
        const body = await readBody(req);
        if (!validPayload(body)) return respond(res, 400, { status: "invalid_autoscan_payload" });
        const stored = await supabase.rpc("autoscan_ingest_scan", { p_payload: body, p_owner_member_id: ownerId });
        return respond(res, 201, { status: "ok", scan: Array.isArray(stored) ? stored[0] : stored });
      }
      if (req.method !== "GET") return respond(res, 405, { status: "method_not_allowed" });
      if (pathname === "/autoscan/scans") {
        const limit = parseLimit(url.searchParams.get("limit"), 30);
        const offset = parseOffset(url.searchParams.get("offset"));
        const filters = {
          vehicleId: url.searchParams.get("vehicle_id"), from: url.searchParams.get("from"),
          to: url.searchParams.get("to"), dtc: url.searchParams.get("dtc"), status: url.searchParams.get("status"),
        };
        if (filters.vehicleId && !UUID.test(filters.vehicleId)) return respond(res, 400, { status: "invalid_vehicle_id" });
        if ((filters.from && !isoDate(filters.from)) || (filters.to && !isoDate(filters.to))) return respond(res, 400, { status: "invalid_date_filter" });
        if (filters.dtc && !/^[A-Z][0-9A-F]{4}$/i.test(filters.dtc)) return respond(res, 400, { status: "invalid_dtc_filter" });
        if (filters.status && !["complete", "incomplete", "failed"].includes(filters.status)) return respond(res, 400, { status: "invalid_status_filter" });
        const result = await queryAutoscanScans(supabase, ownerId, { limit, offset, filters });
        return respond(res, 200, { status: "ok", scans: result.rows, pagination: { limit, offset, has_more: result.hasMore, next_offset: result.hasMore ? offset + limit : null } });
      }
      if (pathname === "/autoscan/scans/latest") return respond(res, 200, { status: "ok", scan: await getAutoscanLatest(supabase, ownerId) });
      if (pathname === "/autoscan/vehicles") return respond(res, 200, { status: "ok", vehicles: await listAutoscanVehicles(supabase, ownerId) });

      const reportMatch = pathname.match(/^\/autoscan\/scans\/([0-9a-f-]+)\/report$/i);
      if (reportMatch) {
        if (!UUID.test(reportMatch[1])) return respond(res, 400, { status: "invalid_scan_id" });
        const report = await getAutoscanReport(supabase, ownerId, reportMatch[1]);
        return report ? respond(res, 200, { status: "ok", report }) : respond(res, 404, { status: "scan_not_found" });
      }
      const measurementMatch = pathname.match(/^\/autoscan\/scans\/([0-9a-f-]+)\/measurements$/i);
      if (measurementMatch) {
        if (!UUID.test(measurementMatch[1])) return respond(res, 400, { status: "invalid_scan_id" });
        const limit = parseLimit(url.searchParams.get("limit"), 100, 500);
        const offset = parseOffset(url.searchParams.get("offset"));
        const pid = url.searchParams.get("pid");
        if (pid && !/^[0-9A-F ]{2,12}$/i.test(pid)) return respond(res, 400, { status: "invalid_pid" });
        const result = await getAutoscanMeasurements(supabase, ownerId, measurementMatch[1], { limit, offset, pid });
        return result ? respond(res, 200, { status: "ok", measurements: result.rows, pagination: { limit, offset, has_more: result.hasMore, next_offset: result.hasMore ? offset + limit : null } }) : respond(res, 404, { status: "scan_not_found" });
      }
      const dtcMatch = pathname.match(/^\/autoscan\/scans\/([0-9a-f-]+)\/dtcs$/i);
      if (dtcMatch) {
        if (!UUID.test(dtcMatch[1])) return respond(res, 400, { status: "invalid_scan_id" });
        const limit = parseLimit(url.searchParams.get("limit"), 100, 500);
        const offset = parseOffset(url.searchParams.get("offset"));
        const result = await getAutoscanDtcs(supabase, ownerId, dtcMatch[1], { limit, offset });
        return result ? respond(res, 200, { status: "ok", dtcs: result.rows, pagination: { limit, offset, has_more: result.hasMore, next_offset: result.hasMore ? offset + limit : null } }) : respond(res, 404, { status: "scan_not_found" });
      }
      const agentMatch = pathname.match(/^\/autoscan\/scans\/([0-9a-f-]+)\/agents$/i);
      if (agentMatch) {
        if (!UUID.test(agentMatch[1])) return respond(res, 400, { status: "invalid_scan_id" });
        const agents = await getAutoscanAgents(supabase, ownerId, agentMatch[1]);
        return agents ? respond(res, 200, { status: "ok", agents }) : respond(res, 404, { status: "scan_not_found" });
      }
      const scanMatch = pathname.match(/^\/autoscan\/scans\/([0-9a-f-]+)$/i);
      if (scanMatch) {
        if (!UUID.test(scanMatch[1])) return respond(res, 400, { status: "invalid_scan_id" });
        const scan = await getAutoscanDetail(supabase, ownerId, scanMatch[1]);
        return scan ? respond(res, 200, { status: "ok", scan }) : respond(res, 404, { status: "scan_not_found" });
      }
      const vehicleMatch = pathname.match(/^\/autoscan\/vehicles\/([0-9a-f-]+)$/i);
      if (vehicleMatch) {
        if (!UUID.test(vehicleMatch[1])) return respond(res, 400, { status: "invalid_vehicle_id" });
        const vehicle = await getAutoscanVehicle(supabase, ownerId, vehicleMatch[1]);
        return vehicle ? respond(res, 200, { status: "ok", vehicle }) : respond(res, 404, { status: "vehicle_not_found" });
      }
      return respond(res, 404, { status: "not_found" });
    } catch (error) {
      console.error("[AutoScan] request failed", error?.message || "unknown error");
      if (isIngest && error?.code === "23505") return respond(res, 409, { status: "scan_idempotency_conflict" });
      return respond(res, error?.status || 500, { status: error?.status === 413 ? "body_too_large" : "autoscan_storage_error" });
    }
  };
}


