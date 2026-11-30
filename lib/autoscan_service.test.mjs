import test from "node:test";
import assert from "node:assert/strict";
import { buildAutoscanContext, isAutoscanQuestion, queryAutoscanScans } from "./autoscan_service.mjs";

const OWNER = "a0b1c2d3-e4f5-4a67-8b90-123456789abc";
const VEHICLE = "b0b1c2d3-e4f5-4a67-8b90-123456789abc";
const LATEST = "c0b1c2d3-e4f5-4a67-8b90-123456789abc";
const PREVIOUS = "d0b1c2d3-e4f5-4a67-8b90-123456789abc";

class Store {
  tables = {
    autoscan_vehicles: [{ id: VEHICLE, owner_member_id: OWNER, make: "Ford", model: "EcoSport XLS", model_year: 2010 }],
    autoscan_scans: [
      { id: LATEST, vehicle_id: VEHICLE, owner_member_id: OWNER, started_at: "2026-11-30T12:00:00Z", processing_status: "complete", duration_s: 20, sample_count: 10, communication: {}, mil: "off" },
      { id: PREVIOUS, vehicle_id: VEHICLE, owner_member_id: OWNER, started_at: "2026-11-29T12:00:00Z", processing_status: "complete", duration_s: 20, sample_count: 10, communication: {}, mil: "off" },
    ],
    autoscan_measurements: [
      { scan_id: LATEST, pid: "01 05", name: "Temperatura refrigerante", unit: "°C", mean_value: 91, min_value: 88, max_value: 95 },
      { scan_id: PREVIOUS, pid: "01 05", name: "Temperatura refrigerante", unit: "°C", mean_value: 89, min_value: 86, max_value: 92 },
      { scan_id: LATEST, pid: "01 0C", name: "RPM", unit: "rpm", mean_value: 800 },
    ],
    autoscan_dtcs: [], autoscan_diagnostic_reports: [], autoscan_agent_runs: [],
    autoscan_maintenance_records: [], autoscan_fuel_events: [],
  };
  calls = [];
  async select(table, query = new URLSearchParams()) {
    this.calls.push({ table, query: new URLSearchParams(query) });
    let rows = [...(this.tables[table] || [])];
    for (const [key, value] of query) {
      if (["select", "order", "limit", "offset", "and"].includes(key)) continue;
      if (value.startsWith("eq.")) rows = rows.filter((row) => String(row[key]) === value.slice(3));
      if (value.startsWith("in.(")) rows = rows.filter((row) => value.slice(4, -1).split(",").includes(String(row[key])));
    }
    const offset = Number(query.get("offset") || 0);
    return rows.slice(offset, offset + Number(query.get("limit") || rows.length));
  }
}

test("AutoScan intent recognizes vehicle and historical metric questions without web-search cues", () => {
  assert.equal(isAutoscanQuestion("¿Cómo está la EcoSport?"), true);
  assert.equal(isAutoscanQuestion("¿Qué valores de STFT y LTFT tenemos?"), true);
  assert.equal(isAutoscanQuestion("¿Qué temperatura hay en Córdoba?"), false);
  assert.equal(isAutoscanQuestion("¿Y qué cambió respecto al anterior?", [{ question: "Compará el último escaneo OBD" }]), true);
});

test("scan listing filters by owner, vehicle and paginates", async () => {
  const store = new Store();
  const result = await queryAutoscanScans(store, OWNER, { limit: 1, offset: 0, filters: { vehicleId: VEHICLE, from: "2026-11-01T00:00:00Z", to: "2026-11-30T23:59:59Z", status: "complete" } });
  assert.equal(result.rows.length, 1);
  assert.equal(result.hasMore, true);
  assert.equal(result.rows[0].vehicle.model, "EcoSport XLS");
  assert.match(store.calls.find((call) => call.table === "autoscan_scans").query.get("and"), /started_at.gte/);
});

test("Gemini context includes only requested PID data from the two compared scans", async () => {
  const store = new Store();
  const context = await buildAutoscanContext(store, OWNER, "Compará la evolución de temperatura del motor de la EcoSport");
  assert.equal(context.available, true);
  assert.deepEqual(context.scans.map((scan) => scan.scan_id), [LATEST, PREVIOUS]);
  assert.deepEqual(context.scans.map((scan) => scan.measurements[0].mean_value), [91, 89]);
  const measurementCalls = store.calls.filter((call) => call.table === "autoscan_measurements");
  assert.equal(measurementCalls.length, 2);
  assert.ok(measurementCalls.every((call) => call.query.get("pid") === "eq.01 05"));
});

test("missing history is represented explicitly instead of fabricated", async () => {
  const store = new Store();
  store.tables.autoscan_scans = [];
  const context = await buildAutoscanContext(store, OWNER, "¿Cómo está la EcoSport?");
  assert.equal(context.available, false);
  assert.equal(context.reason, "no_saved_scans");
});
