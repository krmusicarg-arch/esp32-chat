import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createAutoscanApiHandler } from "./autoscan_api.mjs";

const TOKEN = "autoscan-api-test-token-0123456789-ABCDEFG";
const DEVICE_TOKEN = "local-device-token-0123456789";
const OWNER = "a0b1c2d3-e4f5-4a67-8b90-123456789abc";
const SCAN = "b0b1c2d3-e4f5-4a67-8b90-123456789abc";
const HASH = "a".repeat(64);

function response() {
  return { headers: {}, writeHead(status, headers = {}) { this.statusCode = status; Object.assign(this.headers, headers); }, end(body) { this.body = body; } };
}

function payload() {
  return {
    scan_id: SCAN, content_sha256: HASH,
    source_files: { json: "scan.json", csv: "scan.csv" },
    vehicle: { make: "Ford", model: "EcoSport XLS", model_year: 2010, engine: "1.6 8V" },
    scan: { duration_s: 10, sample_count: 2 }, metrics: {}, dtcs: [], agent_runs: [],
    report: { status: "incomplete" }, report_markdown: "Informe incompleto", processing_status: "incomplete",
  };
}

function request(body, token = TOKEN) {
  return { method: "POST", url: "/api/autoscan/scans", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body };
}

test("AutoScan endpoints reject unauthenticated reads", async () => {
  const handler = createAutoscanApiHandler({ config: {}, supabase: {} });
  const res = response();
  await handler({ method: "GET", url: "/api/autoscan/scans", headers: {} }, res);
  assert.equal(res.statusCode, 401);
});

test("AutoScan ingest requires its dedicated token and persists validated payload", async () => {
  let saved;
  const handler = createAutoscanApiHandler({
    config: { autoscanApiToken: TOKEN, familyMemberId: OWNER },
    supabase: { async rpc(name, args) { saved = { name, args }; return { scan_id: SCAN }; } },
  });
  const res = response();
  await handler(request(payload()), res);
  assert.equal(res.statusCode, 201);
  assert.equal(saved.name, "autoscan_ingest_scan");
  assert.equal(saved.args.p_payload.scan_id, SCAN);
  assert.equal(saved.args.p_owner_member_id, OWNER);
});

test("device token is not accepted as the AutoScan integration credential", async () => {
  const handler = createAutoscanApiHandler({ config: { autoscanApiToken: TOKEN, familyMemberId: OWNER }, supabase: {} });
  const res = response();
  await handler(request(payload(), DEVICE_TOKEN), res);
  assert.equal(res.statusCode, 401);
});

test("scan ID reuse with different content returns an explicit conflict", async () => {
  const handler = createAutoscanApiHandler({
    config: { autoscanApiToken: TOKEN, familyMemberId: OWNER },
    supabase: { async rpc() { throw Object.assign(new Error("idempotency conflict"), { code: "23505" }); } },
  });
  const res = response();
  await handler(request(payload()), res);
  assert.equal(res.statusCode, 409);
  assert.equal(JSON.parse(res.body).status, "scan_idempotency_conflict");
});

test("AutoScan ingest rejects invalid references and hashes before storage", async () => {
  let called = false;
  const handler = createAutoscanApiHandler({
    config: { autoscanApiToken: TOKEN, familyMemberId: OWNER },
    supabase: { async rpc() { called = true; } },
  });
  const body = payload();
  body.content_sha256 = "bad";
  body.source_files.json = "..\\outside.json";
  const res = response();
  await handler(request(body), res);
  assert.equal(res.statusCode, 400);
  assert.equal(called, false);
});

test("complete processing is rejected unless all six agent reports are present", async () => {
  const handler = createAutoscanApiHandler({ config: { autoscanApiToken: TOKEN, familyMemberId: OWNER }, supabase: { async rpc() { assert.fail("must reject before storage"); } } });
  const body = payload();
  body.processing_status = "complete";
  body.report.status = "complete";
  body.report.coordinator = { response: "Conclusión" };
  const res = response();
  await handler(request(body), res);
  assert.equal(res.statusCode, 400);
});

test("complete processing accepts the exact five specialists and coordinator", async () => {
  let saved = false;
  const names = ["obd-data-analyst", "engine-diagnostic", "vehicle-telemetry", "fuel-mileage", "maintenance-advisor", "diagnostic-coordinator"];
  const body = payload();
  body.processing_status = "complete";
  body.report.status = "complete";
  body.report.coordinator = { response: "Conclusión" };
  body.agent_runs = names.map((agent_name) => ({ run_id: randomUUID(), agent_name, agent_id: `id-${agent_name}`, status: "ok", response: `Informe ${agent_name}`, input: "datos" }));
  const handler = createAutoscanApiHandler({ config: { autoscanApiToken: TOKEN, familyMemberId: OWNER }, supabase: { async rpc() { saved = true; return { scan_id: SCAN }; } } });
  const res = response();
  await handler(request(body), res);
  assert.equal(res.statusCode, 201);
  assert.equal(saved, true);
});
