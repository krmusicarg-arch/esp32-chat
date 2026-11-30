import test from "node:test";
import assert from "node:assert/strict";
import { createChatHandler } from "./assistant.mjs";
import { createMobileSessionToken } from "./mobile_auth.mjs";

const MEMBERS = [
  "a0b1c2d3-e4f5-4a67-8b90-123456789abc", "b1c2d3e4-f5a6-4789-8b01-23456789abcd",
  "c2d3e4f5-a6b7-4890-8c12-3456789abcde", "d3e4f5a6-b7c8-4901-8d23-456789abcdef",
];
const OWNER = MEMBERS[0];
const VEHICLE = "e4f5a6b7-c8d9-4012-8e34-56789abcdef0";
const SCAN = "f5a6b7c8-d9e0-4123-8f45-6789abcdef01";
const SECRET = "a".repeat(64);

class FakeStore {
  tables = {
    family_settings: [{ id: 1, family_name: "Familia", expected_members: 4, timezone: "America/Argentina/Cordoba", quiet_hours_start: "22:00:00", quiet_hours_end: "08:00:00", max_proactive_messages_per_day: 2, proactive_enabled: false }],
    family_members: MEMBERS.map((id, index) => ({ id, name: `Integrante ${index + 1}`, active: true, profile: {} })),
    conversations: [], messages: [], memories: [], preferences: [], emotional_context: [], projects: [], proactive_followups: [], reminders: [],
    autoscan_vehicles: [{ id: VEHICLE, owner_member_id: OWNER, make: "Ford", model: "EcoSport XLS", model_year: 2010, engine: "1.6 8V" }],
    autoscan_scans: [{ id: SCAN, owner_member_id: OWNER, vehicle_id: VEHICLE, started_at: "2026-11-30T10:00:00-03:00", duration_s: 572, sample_count: 286, processing_status: "complete", mil: "off", communication: {}, metrics: {}, protocol: "ISO 15765-4 CAN 11/500" }],
    autoscan_dtcs: [], autoscan_measurements: [], autoscan_diagnostic_reports: [{ scan_id: SCAN, status: "complete", report_json: { coordinator: { response: "No se confirmaron fallas; la temperatura fue estable en las mediciones disponibles." } } }],
    autoscan_agent_runs: [], autoscan_maintenance_records: [], autoscan_fuel_events: [],
  };
  async select(table, query = new URLSearchParams()) {
    let rows = [...(this.tables[table] || [])];
    for (const [key, filter] of query) {
      if (["select", "order", "limit", "offset", "or", "and"].includes(key)) continue;
      if (filter.startsWith("eq.")) rows = rows.filter((row) => String(row[key]) === filter.slice(3));
      else if (filter.startsWith("in.(")) rows = rows.filter((row) => filter.slice(4, -1).split(",").includes(String(row[key])));
      else if (filter.startsWith("gt.")) rows = rows.filter((row) => String(row[key]) > filter.slice(3));
    }
    return rows.slice(Number(query.get("offset") || 0), Number(query.get("offset") || 0) + Number(query.get("limit") || rows.length));
  }
  async insert(table, rows) {
    const values = Array.isArray(rows) ? rows : [rows];
    this.tables[table].push(...values);
    return values;
  }
  async update() { return []; }
  async rpc() { return []; }
}

class FakeRedis {
  async allowDailyRequest() { return true; }
  async get() { return null; }
  async set() { return true; }
}

function response() { return { writeHead(status) { this.statusCode = status; }, end(body) { this.body = body; } }; }

for (const channel of ["pwa", "telegram"]) {
  test(`AutoScan context is passed to the shared Gemini conversation path (${channel})`, async () => {
    const store = new FakeStore();
    const bodies = [];
    const fetchImpl = async (_url, options) => {
      const body = JSON.parse(options.body);
      bodies.push(body);
      if (body.generationConfig?.responseMimeType === "application/json") {
        return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify({ memories: [], preferences: [], emotionalContext: [], projects: [], tasks: [], reminders: [], calendarEvents: [], followups: [], completedFollowupIds: [], cancelledFollowupIds: [], completedTaskIds: [], reopenedTaskIds: [], completedReminderIds: [], subjectMemberId: null, clarificationQuestion: null }) }] } }] }));
      }
      return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: "Según el escaneo del 30 de noviembre, no se confirmó una falla." }] } }] }));
    };
    const handler = createChatHandler({
      config: { apiKey: "test-key", tavilyApiKey: "test-tavily", deviceToken: "a-test-device-token-0123456789", mobileSessionSecret: SECRET, familyMemberId: null, deviceId: null, model: "gemini-3.5-flash-lite", searchEnabled: true, searchDepth: "basic", maxResults: 5, monthlyCreditLimit: 900, maxDailyRequests: 20 },
      redis: new FakeRedis(), supabase: store, fetchImpl,
      scheduleBackground: (task) => { task.catch(() => {}); },
      clock: () => new Date("2026-11-30T15:00:00.000Z"),
    });
    const res = response();
    const token = createMobileSessionToken(SECRET, OWNER, new Date("2026-11-30T15:00:00.000Z"));
    await handler({ method: "POST", headers: { authorization: `Bearer ${token}`, "x-assistant-channel": channel }, body: { question: "¿Cómo está la EcoSport?", history: [], speaker_id: OWNER } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(JSON.parse(res.body).answer, "Según el escaneo del 30 de noviembre, no se confirmó una falla.");
    const conversation = bodies.find((body) => body.systemInstruction?.parts?.[0]?.text.includes("Contexto AutoScan JSON"));
    assert.ok(conversation, "the saved Supabase scan must be included in the Gemini context");
    assert.match(conversation.systemInstruction.parts[0].text, /2026-11-30T10:00:00-03:00/);
    assert.equal(conversation.tools, undefined, "historical AutoScan questions must not trigger web searches");
    assert.ok(store.tables.messages.some((message) => message.role === "assistant"));
  });
}
