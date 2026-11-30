-- AutoScan AI: additive schema only; no existing family data is changed.
BEGIN;

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_member_id uuid NOT NULL REFERENCES family_assistant.family_members(id) ON DELETE CASCADE,
  vehicle_key text NOT NULL,
  make text NOT NULL DEFAULT '',
  model text NOT NULL DEFAULT '',
  model_year integer,
  trim text NOT NULL DEFAULT '',
  engine text NOT NULL DEFAULT '',
  drivetrain text NOT NULL DEFAULT '',
  vin text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (owner_member_id, vehicle_key),
  CHECK (model_year IS NULL OR model_year BETWEEN 1900 AND 2100)
);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_scans (
  id uuid PRIMARY KEY,
  vehicle_id uuid NOT NULL REFERENCES family_assistant.autoscan_vehicles(id) ON DELETE CASCADE,
  owner_member_id uuid NOT NULL REFERENCES family_assistant.family_members(id) ON DELETE CASCADE,
  content_sha256 text NOT NULL CHECK (content_sha256 ~ '^[0-9a-f]{64}$'),
  source_json_name text NOT NULL,
  source_csv_name text NOT NULL,
  started_at timestamptz,
  generated_at timestamptz,
  duration_s numeric(14,3) NOT NULL DEFAULT 0 CHECK (duration_s >= 0),
  sample_count integer NOT NULL DEFAULT 0 CHECK (sample_count >= 0),
  csv_rows integer NOT NULL DEFAULT 0 CHECK (csv_rows >= 0),
  configured_interval_s numeric(12,3),
  protocol text,
  communication jsonb NOT NULL DEFAULT '{}'::jsonb,
  metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
  missing_samples jsonb NOT NULL DEFAULT '{}'::jsonb,
  source_payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  mil text CHECK (mil IS NULL OR mil IN ('on','off')),
  processing_status text NOT NULL CHECK (processing_status IN ('complete','incomplete','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS autoscan_scans_owner_latest_idx
  ON family_assistant.autoscan_scans (owner_member_id, started_at DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS autoscan_scans_vehicle_latest_idx
  ON family_assistant.autoscan_scans (vehicle_id, started_at DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS autoscan_scans_hash_idx
  ON family_assistant.autoscan_scans (owner_member_id, content_sha256);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_measurements (
  scan_id uuid NOT NULL REFERENCES family_assistant.autoscan_scans(id) ON DELETE CASCADE,
  parameter_key text NOT NULL,
  pid text NOT NULL,
  name text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT '',
  samples integer NOT NULL DEFAULT 0,
  valid_values integer NOT NULL DEFAULT 0,
  min_value numeric,
  max_value numeric,
  mean_value numeric,
  first_value numeric,
  last_value numeric,
  median_interval_s numeric,
  raw_first text,
  raw_last text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  PRIMARY KEY (scan_id, parameter_key)
);
CREATE INDEX IF NOT EXISTS autoscan_measurements_pid_idx
  ON family_assistant.autoscan_measurements (pid, scan_id);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_dtcs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id uuid NOT NULL REFERENCES family_assistant.autoscan_scans(id) ON DELETE CASCADE,
  code text NOT NULL,
  status text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  UNIQUE (scan_id, code, status)
);
CREATE INDEX IF NOT EXISTS autoscan_dtcs_code_idx
  ON family_assistant.autoscan_dtcs (code, scan_id);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_diagnostic_reports (
  scan_id uuid PRIMARY KEY REFERENCES family_assistant.autoscan_scans(id) ON DELETE CASCADE,
  status text NOT NULL CHECK (status IN ('complete','incomplete','failed')),
  report_markdown text NOT NULL DEFAULT '',
  report_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  metrics_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_agent_runs (
  run_id uuid PRIMARY KEY,
  scan_id uuid NOT NULL REFERENCES family_assistant.autoscan_scans(id) ON DELETE CASCADE,
  agent_id text NOT NULL,
  agent_name text NOT NULL,
  started_at timestamptz,
  finished_at timestamptz,
  status text NOT NULL,
  duration_s numeric(14,3),
  input_text text NOT NULL DEFAULT '',
  response_text text NOT NULL DEFAULT '',
  error_text text,
  stdout_text text NOT NULL DEFAULT '',
  stderr_text text NOT NULL DEFAULT '',
  UNIQUE (scan_id, run_id)
);
CREATE INDEX IF NOT EXISTS autoscan_agent_runs_scan_idx
  ON family_assistant.autoscan_agent_runs (scan_id, started_at);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_maintenance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES family_assistant.autoscan_vehicles(id) ON DELETE CASCADE,
  scan_id uuid REFERENCES family_assistant.autoscan_scans(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'suggested',
  due_at timestamptz,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS autoscan_maintenance_vehicle_idx
  ON family_assistant.autoscan_maintenance_records (vehicle_id, due_at);

CREATE TABLE IF NOT EXISTS family_assistant.autoscan_fuel_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES family_assistant.autoscan_vehicles(id) ON DELETE CASCADE,
  scan_id uuid REFERENCES family_assistant.autoscan_scans(id) ON DELETE SET NULL,
  occurred_at timestamptz NOT NULL DEFAULT now(),
  liters numeric(10,3) CHECK (liters IS NULL OR liters >= 0),
  odometer_km numeric(14,3) CHECK (odometer_km IS NULL OR odometer_km >= 0),
  price numeric(12,2) CHECK (price IS NULL OR price >= 0),
  currency text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX IF NOT EXISTS autoscan_fuel_events_vehicle_idx
  ON family_assistant.autoscan_fuel_events (vehicle_id, occurred_at DESC);

ALTER TABLE family_assistant.autoscan_vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_scans ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_measurements ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_dtcs ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_diagnostic_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_maintenance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE family_assistant.autoscan_fuel_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON family_assistant.autoscan_vehicles, family_assistant.autoscan_scans,
  family_assistant.autoscan_measurements, family_assistant.autoscan_dtcs,
  family_assistant.autoscan_diagnostic_reports, family_assistant.autoscan_agent_runs,
  family_assistant.autoscan_maintenance_records, family_assistant.autoscan_fuel_events
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON family_assistant.autoscan_vehicles, family_assistant.autoscan_scans,
  family_assistant.autoscan_measurements, family_assistant.autoscan_dtcs,
  family_assistant.autoscan_diagnostic_reports, family_assistant.autoscan_agent_runs,
  family_assistant.autoscan_maintenance_records, family_assistant.autoscan_fuel_events
  TO service_role;

-- One transactional, idempotent write path; exposed only to the backend service role.
CREATE OR REPLACE FUNCTION family_assistant.autoscan_ingest_scan(p_payload jsonb, p_owner_member_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = family_assistant, public
AS $function$
DECLARE
  v_vehicle jsonb := COALESCE(p_payload->'vehicle', '{}'::jsonb);
  v_scan jsonb := COALESCE(p_payload->'scan', '{}'::jsonb);
  v_scan_id uuid := (p_payload->>'scan_id')::uuid;
  v_vehicle_id uuid;
  v_key text;
  v_item jsonb;
  v_run jsonb;
  v_parameter record;
  v_existing_hash text;
  v_maintenance jsonb;
  v_fuel jsonb;
BEGIN
  IF p_owner_member_id IS NULL OR v_scan_id IS NULL THEN
    RAISE EXCEPTION 'scan_id and owner member are required';
  END IF;
  IF COALESCE(p_payload->>'content_sha256','') !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'content hash is invalid';
  END IF;
  SELECT content_sha256 INTO v_existing_hash FROM autoscan_scans WHERE id=v_scan_id;
  IF FOUND AND (v_existing_hash <> p_payload->>'content_sha256' OR NOT EXISTS (SELECT 1 FROM autoscan_scans WHERE id=v_scan_id AND owner_member_id=p_owner_member_id)) THEN
    RAISE EXCEPTION USING ERRCODE = '23505', MESSAGE = 'scan idempotency conflict';
  END IF;

  v_key := COALESCE(NULLIF(v_vehicle->>'vehicle_key',''), NULLIF(v_vehicle->>'vin',''),
    encode(digest(lower(concat_ws('|', COALESCE(v_vehicle->>'marca',v_vehicle->>'make',''),
      COALESCE(v_vehicle->>'modelo',v_vehicle->>'model',''),
      COALESCE(v_vehicle->>'anio',v_vehicle->>'model_year',''),
      COALESCE(v_vehicle->>'motor',v_vehicle->>'engine',''))), 'sha256'), 'hex'));

  INSERT INTO autoscan_vehicles(owner_member_id, vehicle_key, make, model, model_year, trim, engine, drivetrain, vin, metadata)
  VALUES (p_owner_member_id, v_key,
    COALESCE(v_vehicle->>'make',v_vehicle->>'marca',''),
    COALESCE(v_vehicle->>'model',v_vehicle->>'modelo',''),
    NULLIF(COALESCE(v_vehicle->>'model_year',v_vehicle->>'anio',''),'')::integer,
    COALESCE(v_vehicle->>'trim',''),
    COALESCE(v_vehicle->>'engine',v_vehicle->>'motor',''),
    COALESCE(v_vehicle->>'drivetrain',v_vehicle->>'traccion',''),
    NULLIF(v_vehicle->>'vin',''), v_vehicle)
  ON CONFLICT (owner_member_id, vehicle_key) DO UPDATE SET
    make=EXCLUDED.make, model=EXCLUDED.model, model_year=EXCLUDED.model_year,
    trim=EXCLUDED.trim, engine=EXCLUDED.engine, drivetrain=EXCLUDED.drivetrain,
    vin=COALESCE(EXCLUDED.vin, autoscan_vehicles.vin), metadata=EXCLUDED.metadata, updated_at=now()
  RETURNING id INTO v_vehicle_id;

  INSERT INTO autoscan_scans(id, vehicle_id, owner_member_id, content_sha256, source_json_name, source_csv_name,
    started_at, generated_at, duration_s, sample_count, csv_rows, configured_interval_s, protocol,
    communication, metrics, missing_samples, source_payload, mil, processing_status)
  VALUES (v_scan_id, v_vehicle_id, p_owner_member_id,
    p_payload->>'content_sha256', COALESCE(p_payload->'source_files'->>'json','scan.json'),
    COALESCE(p_payload->'source_files'->>'csv','scan.csv'),
    NULLIF(v_scan->>'started_at','')::timestamptz, NULLIF(v_scan->>'generated_at','')::timestamptz,
    COALESCE(NULLIF(v_scan->>'duration_s','')::numeric,0), COALESCE(NULLIF(v_scan->>'sample_count','')::integer,0),
    COALESCE(NULLIF(v_scan->>'csv_rows','')::integer,0), NULLIF(v_scan->>'configured_interval_s','')::numeric,
    p_payload->'communication'->>'configured_protocol', COALESCE(p_payload->'communication','{}'::jsonb),
    COALESCE(p_payload->'metrics','{}'::jsonb), COALESCE(p_payload->'missing_samples_by_pid','{}'::jsonb),
    p_payload, NULLIF(p_payload->>'mil',''),
    COALESCE(p_payload->>'processing_status','incomplete'))
  ON CONFLICT (id) DO UPDATE SET
    vehicle_id=EXCLUDED.vehicle_id, owner_member_id=EXCLUDED.owner_member_id,
    content_sha256=EXCLUDED.content_sha256, source_json_name=EXCLUDED.source_json_name,
    source_csv_name=EXCLUDED.source_csv_name, started_at=EXCLUDED.started_at,
    generated_at=EXCLUDED.generated_at, duration_s=EXCLUDED.duration_s,
    sample_count=EXCLUDED.sample_count, csv_rows=EXCLUDED.csv_rows,
    configured_interval_s=EXCLUDED.configured_interval_s, protocol=EXCLUDED.protocol,
    communication=EXCLUDED.communication, metrics=EXCLUDED.metrics,
    missing_samples=EXCLUDED.missing_samples, source_payload=EXCLUDED.source_payload,
    mil=EXCLUDED.mil, processing_status=EXCLUDED.processing_status, updated_at=now();

  DELETE FROM autoscan_measurements WHERE scan_id=v_scan_id;
  FOR v_parameter IN SELECT key, value FROM jsonb_each(COALESCE(p_payload->'metrics','{}'::jsonb)) LOOP
    INSERT INTO autoscan_measurements(scan_id, parameter_key, pid, name, unit, samples, valid_values,
      min_value, max_value, mean_value, first_value, last_value, median_interval_s, raw_first, raw_last, detail)
    VALUES (v_scan_id, v_parameter.key, v_parameter.key, COALESCE(v_parameter.value->>'name',''),
      COALESCE(v_parameter.value->>'unit',''), COALESCE(NULLIF(v_parameter.value->>'samples','')::integer,0),
      COALESCE(NULLIF(v_parameter.value->>'valid_values','')::integer,0),
      NULLIF(v_parameter.value->>'min','')::numeric, NULLIF(v_parameter.value->>'max','')::numeric,
      NULLIF(v_parameter.value->>'mean','')::numeric, NULLIF(v_parameter.value->>'first','')::numeric,
      NULLIF(v_parameter.value->>'last','')::numeric, NULLIF(v_parameter.value->>'median_interval_s','')::numeric,
      NULLIF(v_parameter.value->>'raw_first',''), NULLIF(v_parameter.value->>'raw_last',''), v_parameter.value);
  END LOOP;
  DELETE FROM autoscan_dtcs WHERE scan_id=v_scan_id;
  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'dtcs','[]'::jsonb)) LOOP
    INSERT INTO autoscan_dtcs(scan_id, code, status, description, metadata)
    VALUES (v_scan_id, CASE WHEN jsonb_typeof(v_item)='string' THEN v_item#>>'{}' ELSE COALESCE(v_item->>'code','N/D') END, COALESCE(v_item->>'status',''),
      COALESCE(v_item->>'description',''), v_item);
  END LOOP;
  INSERT INTO autoscan_diagnostic_reports(scan_id, status, report_markdown, report_json, metrics_json)
  VALUES (v_scan_id, COALESCE(p_payload->'report'->>'status','incomplete'),
    COALESCE(p_payload->>'report_markdown',''), COALESCE(p_payload->'report','{}'::jsonb),
    COALESCE(p_payload->'metrics','{}'::jsonb))
  ON CONFLICT (scan_id) DO UPDATE SET status=EXCLUDED.status, report_markdown=EXCLUDED.report_markdown,
    report_json=EXCLUDED.report_json, metrics_json=EXCLUDED.metrics_json, created_at=now();
  DELETE FROM autoscan_agent_runs WHERE scan_id=v_scan_id;
  DELETE FROM autoscan_maintenance_records WHERE scan_id=v_scan_id;
  DELETE FROM autoscan_fuel_events WHERE scan_id=v_scan_id;
  FOR v_maintenance IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'maintenance_records','[]'::jsonb)) LOOP
    INSERT INTO autoscan_maintenance_records(vehicle_id, scan_id, title, description, status, due_at, metadata)
    VALUES (v_vehicle_id, v_scan_id, COALESCE(v_maintenance->>'title','Maintenance recommendation'), COALESCE(v_maintenance->>'description',''), COALESCE(v_maintenance->>'status','suggested'), NULLIF(v_maintenance->>'due_at','')::timestamptz, COALESCE(v_maintenance->'metadata','{}'::jsonb));
  END LOOP;
  FOR v_fuel IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'fuel_events','[]'::jsonb)) LOOP
    INSERT INTO autoscan_fuel_events(vehicle_id, scan_id, occurred_at, liters, odometer_km, price, currency, metadata)
    VALUES (v_vehicle_id, v_scan_id, COALESCE(NULLIF(v_fuel->>'occurred_at','')::timestamptz, now()), NULLIF(v_fuel->>'liters','')::numeric, NULLIF(v_fuel->>'odometer_km','')::numeric, NULLIF(v_fuel->>'price','')::numeric, NULLIF(v_fuel->>'currency',''), COALESCE(v_fuel->'metadata','{}'::jsonb));
  END LOOP;
  FOR v_run IN SELECT value FROM jsonb_array_elements(COALESCE(p_payload->'agent_runs','[]'::jsonb)) LOOP
    INSERT INTO autoscan_agent_runs(run_id, scan_id, agent_id, agent_name, started_at, finished_at,
      status, duration_s, input_text, response_text, error_text, stdout_text, stderr_text)
    VALUES (COALESCE(NULLIF(v_run->>'run_id','')::uuid, gen_random_uuid()), v_scan_id,
      COALESCE(v_run->>'agent_id','unknown'), COALESCE(v_run->>'agent_name','unknown'),
      NULLIF(v_run->>'started_at','')::timestamptz, NULLIF(v_run->>'finished_at','')::timestamptz,
      COALESCE(v_run->>'status','unknown'), NULLIF(v_run->>'duration_s','')::numeric,
      COALESCE(v_run->>'input',''), COALESCE(v_run->>'response',''), NULLIF(v_run->>'error',''),
      COALESCE(v_run->>'stdout',''), COALESCE(v_run->>'stderr',''))
    ON CONFLICT (run_id) DO UPDATE SET status=EXCLUDED.status, duration_s=EXCLUDED.duration_s,
      response_text=EXCLUDED.response_text, error_text=EXCLUDED.error_text,
      stdout_text=EXCLUDED.stdout_text, stderr_text=EXCLUDED.stderr_text;
  END LOOP;
  RETURN jsonb_build_object('scan_id',v_scan_id,'vehicle_id',v_vehicle_id,'status','stored');
END;
$function$;
REVOKE ALL ON FUNCTION family_assistant.autoscan_ingest_scan(jsonb, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION family_assistant.autoscan_ingest_scan(jsonb, uuid) TO service_role;

COMMIT;
