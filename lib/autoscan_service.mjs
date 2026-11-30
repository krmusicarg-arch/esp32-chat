const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PID = /^[0-9A-F ]{2,12}$/i;

function ownerFilter(ownerId) {
  return new URLSearchParams({ owner_member_id: `eq.${ownerId}` });
}

async function ownedScan(supabase, ownerId, scanId) {
  const query = ownerFilter(ownerId);
  query.set("select", "id,vehicle_id");
  query.set("id", `eq.${scanId}`);
  query.set("limit", "1");
  return (await supabase.select("autoscan_scans", query))[0] || null;
}

async function attachVehicles(supabase, ownerId, scans) {
  const vehicleIds = [...new Set(scans.map((scan) => scan.vehicle_id).filter((id) => UUID.test(id || "")))];
  const vehicles = vehicleIds.length ? await supabase.select("autoscan_vehicles", new URLSearchParams({
    select: "id,make,model,model_year,trim,engine,drivetrain",
    id: `in.(${vehicleIds.join(",")})`, owner_member_id: `eq.${ownerId}`,
  })) : [];
  const byId = new Map(vehicles.map((vehicle) => [vehicle.id, vehicle]));
  return scans.map((scan) => ({ ...scan, vehicle: byId.get(scan.vehicle_id) || null }));
}

export async function queryAutoscanScans(supabase, ownerId, { limit = 30, offset = 0, filters = {} } = {}) {
  const query = ownerFilter(ownerId);
  query.set("select", "id,vehicle_id,owner_member_id,started_at,generated_at,duration_s,sample_count,csv_rows,processing_status,mil,content_sha256,protocol,created_at");
  query.set("order", "started_at.desc.nullslast,created_at.desc");
  query.set("limit", String(Math.min(Math.max(limit, 1), 100) + 1));
  query.set("offset", String(Math.min(Math.max(offset, 0), 100_000)));
  if (filters.vehicleId) query.set("vehicle_id", `eq.${filters.vehicleId}`);
  if (filters.from && filters.to) query.set("and", `(started_at.gte.${filters.from},started_at.lte.${filters.to})`);
  else if (filters.from) query.set("started_at", `gte.${filters.from}`);
  else if (filters.to) query.set("started_at", `lte.${filters.to}`);

  if (filters.status) query.set("processing_status", `eq.${filters.status}`);
  if (filters.dtc) {
    const dtcs = await supabase.select("autoscan_dtcs", new URLSearchParams({ select: "scan_id", code: `eq.${filters.dtc}`, limit: "5000" }));
    const ids = [...new Set(dtcs.map((row) => row.scan_id).filter((id) => UUID.test(id || "")))];
    if (!ids.length) return { rows: [], hasMore: false };
    query.set("id", `in.(${ids.join(",")})`);
  }
  const scans = await supabase.select("autoscan_scans", query);
  const hasMore = scans.length > limit;
  const rows = await attachVehicles(supabase, ownerId, scans.slice(0, limit));
  return { rows, hasMore };
}

export async function listAutoscanScans(supabase, ownerId, limit = 30) {
  const result = await queryAutoscanScans(supabase, ownerId, { limit });
  return result.rows;
}

export async function getAutoscanSummary(supabase, ownerId, scanId) {
  const query = ownerFilter(ownerId);
  query.set("select", "id,vehicle_id,owner_member_id,started_at,generated_at,duration_s,sample_count,csv_rows,configured_interval_s,processing_status,mil,protocol,communication,metrics,missing_samples,created_at");
  query.set("id", `eq.${scanId}`);
  query.set("limit", "1");
  const scan = (await supabase.select("autoscan_scans", query))[0];
  if (!scan) return null;
  const vehicleQuery = new URLSearchParams({ select: "id,make,model,model_year,trim,engine,drivetrain", id: `eq.${scan.vehicle_id}`, owner_member_id: `eq.${ownerId}`, limit: "1" });
  scan.vehicle = (await supabase.select("autoscan_vehicles", vehicleQuery))[0] || null;
  return scan;
}

export async function getAutoscanLatest(supabase, ownerId) {
  const scans = await listAutoscanScans(supabase, ownerId, 1);
  if (!scans.length) return null;
  return getAutoscanDetail(supabase, ownerId, scans[0].id);
}

export async function getAutoscanDetail(supabase, ownerId, scanId) {
  const scan = await getAutoscanSummary(supabase, ownerId, scanId);
  if (!scan) return null;
  const [measurements, dtcs, reports, runs] = await Promise.all([
    getAutoscanMeasurements(supabase, ownerId, scanId, { limit: 500, offset: 0 }),
    getAutoscanDtcs(supabase, ownerId, scanId, { limit: 500, offset: 0 }),
    supabase.select("autoscan_diagnostic_reports", new URLSearchParams({ select: "*", scan_id: `eq.${scanId}`, limit: "1" })),
    getAutoscanAgents(supabase, ownerId, scanId),
  ]);
  return { ...scan, measurements: measurements?.rows || [], dtcs: dtcs?.rows || [], report: (reports || [])[0] || null, agentRuns: runs || [] };
}

export async function getAutoscanReport(supabase, ownerId, scanId) {
  if (!(await ownedScan(supabase, ownerId, scanId))) return null;
  const reportQuery = new URLSearchParams({ select: "*", scan_id: `eq.${scanId}`, limit: "1" });
  return (await supabase.select("autoscan_diagnostic_reports", reportQuery))[0] || null;
}

export async function getAutoscanMeasurements(supabase, ownerId, scanId, { limit = 100, offset = 0, pid = null } = {}) {
  if (!(await ownedScan(supabase, ownerId, scanId))) return null;
  const query = new URLSearchParams({
    select: "scan_id,parameter_key,pid,name,unit,samples,valid_values,min_value,max_value,mean_value,first_value,last_value,median_interval_s,raw_first,raw_last,detail",
    scan_id: `eq.${scanId}`, order: "pid.asc,parameter_key.asc", limit: String(Math.min(Math.max(limit, 1), 500) + 1), offset: String(Math.max(offset, 0)),
  });
  if (pid) query.set("pid", `eq.${pid}`);
  const rows = await supabase.select("autoscan_measurements", query);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

export async function getAutoscanDtcs(supabase, ownerId, scanId, { limit = 100, offset = 0 } = {}) {
  if (!(await ownedScan(supabase, ownerId, scanId))) return null;
  const query = new URLSearchParams({ select: "id,scan_id,code,status,description,metadata", scan_id: `eq.${scanId}`, order: "code.asc", limit: String(Math.min(Math.max(limit, 1), 500) + 1), offset: String(Math.max(offset, 0)) });
  const rows = await supabase.select("autoscan_dtcs", query);
  return { rows: rows.slice(0, limit), hasMore: rows.length > limit };
}

export async function getAutoscanAgents(supabase, ownerId, scanId) {
  if (!(await ownedScan(supabase, ownerId, scanId))) return null;
  return supabase.select("autoscan_agent_runs", new URLSearchParams({
    select: "run_id,agent_id,agent_name,started_at,finished_at,status,duration_s,response_text,error_text",
    scan_id: `eq.${scanId}`, order: "started_at.asc", limit: "6",
  }));
}

export async function listAutoscanVehicles(supabase, ownerId) {
  const query = ownerFilter(ownerId);
  query.set("select", "*");
  query.set("order", "updated_at.desc");
  return supabase.select("autoscan_vehicles", query);
}

export async function getAutoscanVehicle(supabase, ownerId, vehicleId) {
  const query = ownerFilter(ownerId);
  query.set("select", "*");
  query.set("id", `eq.${vehicleId}`);
  query.set("limit", "1");
  return (await supabase.select("autoscan_vehicles", query))[0] || null;
}

export function isAutoscanQuestion(question, history = []) {
  const current = String(question || "").toLocaleLowerCase("es-AR");
  const cue = /\b(?:autoscan|auto\s*scan|escaneo|diagn[oó]stico|obd(?:-ii)?|dtc|c[oó]digos?\s+de\s+fallas?|eco\s*sport|motor|refrigerante|coolant|stft|ltft|kilometraje|od[oó]metro|consumo|combustible|autonom[ií]a|readiness|monitores?|mantenimiento|especialistas?|agentes?)\b/iu;
  if (cue.test(current)) return true;
  const normalizedCurrent = current.normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/^[¿¡\\s]+/u, "");
  return /^(?:y\s+)?(?:el\s+anterior|respecto\s+al\s+anterior|que\s+cambio|y\s+eso|y\s+ahora)\b/u.test(normalizedCurrent)
    && history.slice(-3).some((turn) => cue.test(`${turn.question || ""} ${turn.answer || ""}`));
}
function metricPids(question) {
  const q = String(question || "").toLocaleLowerCase("es-AR");
  const pids = [];
  if (/temperatura|refrigerante|coolant/u.test(q)) pids.push("01 05");
  if (/stft|short.?term/u.test(q)) pids.push("01 06");
  if (/ltft|long.?term/u.test(q)) pids.push("01 07");
  if (/rpm|revoluciones/u.test(q)) pids.push("01 0C");
  if (/velocidad/u.test(q)) pids.push("01 0D");
  if (/carga calculada/u.test(q)) pids.push("01 04");
  if (/presi[oó]n|map\b/u.test(q)) pids.push("01 0B");
  if (/combustible|nafta|nivel de combustible/u.test(q)) pids.push("01 2F");
  return [...new Set(pids)];
}

export async function buildAutoscanContext(supabase, ownerId, question, history = []) {
  const q = String(question || "").toLocaleLowerCase("es-AR");
  const compare = /compar|cambi[oó]|diferencia|anterior|evolucion|evoluci[oó]n/u.test(q);
  const hasDtc = /dtc|c[oó]digo|falla/u.test(q);
  const asksAgents = /agentes?|especialistas?/u.test(q);
  const asksMaintenance = /mantenimiento|recomendaci[oó]n|pendiente/u.test(q);
  const asksFuel = /combustible|nafta|litros|consumo|autonom[ií]a/u.test(q);
  const vehicles = await listAutoscanVehicles(supabase, ownerId);
  const normalize = (value) => String(value || "").toLocaleLowerCase("es-AR").normalize("NFD").replace(/\p{Diacritic}/gu, "");
  const normalizedQuestion = normalize(question);
  const matchingVehicle = vehicles.find((vehicle) => [vehicle.make, vehicle.model, vehicle.trim]
    .filter(Boolean).some((part) => {
      const normalizedPart = normalize(part);
      return normalizedQuestion.includes(normalizedPart)
        || normalizedPart.split(/\s+/u).some((word) => word.length >= 4 && normalizedQuestion.includes(word));
    }));
  const vehicleCue = /\b(?:eco\s*sport|veh[ií]culo|auto|ford)\b/iu.test(q);
  if (vehicleCue && vehicles.length > 1 && !matchingVehicle) return { available: false, reason: "vehicle_ambiguous", vehicles: vehicles.map(({ make, model, model_year }) => ({ make, model, model_year })), rule: "Hay varios vehículos guardados; preguntá cuál antes de responder." };
  const selectedVehicle = matchingVehicle || (vehicles.length === 1 ? vehicles[0] : null);
  if (vehicles.length > 1 && !selectedVehicle) return { available: false, reason: "vehicle_required", vehicles: vehicles.map(({ make, model, model_year }) => ({ make, model, model_year })), rule: "Hay varios vehículos guardados; no mezcles sus datos." };
  const scans = await queryAutoscanScans(supabase, ownerId, { limit: compare ? 2 : 1, filters: selectedVehicle ? { vehicleId: selectedVehicle.id } : {} });
  if (!scans.rows.length) return { available: false, reason: "no_saved_scans", rule: "No existe un diagnóstico guardado en Supabase; no supongas valores." };
  const selected = scans.rows.slice(0, compare ? 2 : 1);
  const output = { available: true, scan_count: scans.rows.length, scans: [] };
  const pids = metricPids(q);
  for (const scanRow of selected) {
    const scan = await getAutoscanSummary(supabase, ownerId, scanRow.id);
    const item = {
      scan_id: scan.id,
      captured_at: scan.started_at || scan.generated_at || scan.created_at,
      vehicle: scan.vehicle,
      duration_seconds: scan.duration_s,
      sample_count: scan.sample_count,
      processing_status: scan.processing_status,
      mil: scan.mil || "not_available",
      protocol: scan.protocol || scan.communication?.ford_protocol || "not_available",
    };
    if (hasDtc || (!asksMaintenance && !asksFuel && !asksAgents && !pids.length)) {
      const dtcRows = await getAutoscanDtcs(supabase, ownerId, scan.id, { limit: 100, offset: 0 });
      item.dtcs = dtcRows?.rows || [];
    }
    if (pids.length) {
      const measurements = await Promise.all(pids.map((pid) => getAutoscanMeasurements(supabase, ownerId, scan.id, { pid, limit: 20, offset: 0 })));
      item.measurements = measurements.flatMap((result) => result?.rows || []);
    }
    if (asksFuel) {
      const parameters = scan.communication?.ford_parameters || {};
      item.fuel_reading = parameters.combustible || null;
      const fuelQuery = new URLSearchParams({ select: "occurred_at,liters,odometer_km,price,currency,metadata", vehicle_id: `eq.${scan.vehicle_id}`, order: "occurred_at.desc", limit: "10" });
      item.fuel_events = await supabase.select("autoscan_fuel_events", fuelQuery);
    }
    if (asksMaintenance) {
      const maintenanceQuery = new URLSearchParams({ select: "title,description,status,due_at,metadata,created_at", vehicle_id: `eq.${scan.vehicle_id}`, order: "created_at.desc", limit: "20" });
      item.maintenance_records = (await supabase.select("autoscan_maintenance_records", maintenanceQuery)).filter((entry) => !["completed", "done", "cancelled", "dismissed", "resolved"].includes(String(entry.status || "").toLowerCase()));
      const reportRows = await supabase.select("autoscan_diagnostic_reports", new URLSearchParams({ select: "report_json", scan_id: `eq.${scan.id}`, limit: "1" }));
      item.coordinator_report = reportRows[0]?.report_json?.coordinator?.response || null;
    } else if (!pids.length && !asksFuel && !hasDtc && !asksAgents) {
      const reportRows = await supabase.select("autoscan_diagnostic_reports", new URLSearchParams({ select: "status,report_json,report_markdown", scan_id: `eq.${scan.id}`, limit: "1" }));
      const report = reportRows[0];
      item.report_status = report?.status || "not_available";
      item.coordinator_report = report?.report_json?.coordinator?.response || report?.report_markdown || null;
    }
    if (asksAgents) {
      item.agent_runs = await getAutoscanAgents(supabase, ownerId, scan.id) || [];
    }
    if (scan.communication?.ford_parameters) {
      item.ford_parameters = Object.fromEntries(Object.entries(scan.communication.ford_parameters)
        .filter(([key]) => asksFuel ? ["combustible", "odometro", "autonomia"].includes(key) : key === "odometro"));
    }
    output.scans.push(item);
  }
  output.rules = [
    "Usá solo datos incluidos; no inventes ni estimes valores ausentes.",
    "Indicá la fecha del escaneo usado y distinguí mediciones de conclusiones del informe coordinador.",
    "No confundas distancia desde borrado de DTC con odómetro real; si el DID no fue leído, informá no disponible.",
    "No deduzcas litros o autonomía a partir de porcentaje de combustible ni afirmes fallas no confirmadas.",
  ];
  return output;
}








