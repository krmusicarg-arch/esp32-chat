-- Ejecutar una sola vez. Requiere la migración 20261125 aplicada.
-- Conserva los avisos existentes y sus próximas ejecuciones.
BEGIN;
LOCK TABLE family_assistant.reminders IN ACCESS EXCLUSIVE MODE;
CREATE TABLE family_assistant.reminder_schedules (
  reminder_id uuid PRIMARY KEY REFERENCES family_assistant.reminders(id) ON DELETE CASCADE,
  next_at timestamptz NOT NULL,
  anchor_day integer NOT NULL CHECK (anchor_day BETWEEN 1 AND 31)
);
INSERT INTO family_assistant.reminder_schedules (reminder_id, next_at, anchor_day)
SELECT id, scheduled_at, extract(day from scheduled_at AT TIME ZONE recurrence_timezone)::integer
FROM family_assistant.reminders WHERE scheduled_at IS NOT NULL;
CREATE INDEX reminder_schedules_next_at_idx ON family_assistant.reminder_schedules(next_at);
ALTER TABLE family_assistant.reminders DROP CONSTRAINT IF EXISTS reminders_recurrence_rule_check;
ALTER TABLE family_assistant.reminders ADD CONSTRAINT reminders_recurrence_rule_check
  CHECK (recurrence_rule IN ('none', 'daily', 'weekly', 'monthly'));
ALTER TABLE family_assistant.reminders DROP COLUMN scheduled_at;

CREATE OR REPLACE FUNCTION family_assistant.create_family_reminder(
  p_task_id uuid,
  p_title text,
  p_description text,
  p_scheduled_at timestamptz,
  p_created_by uuid,
  p_metadata jsonb,
  p_recurrence_rule text
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = family_assistant, pg_temp
AS $function$
DECLARE
  v_reminder_id uuid;
  v_expected_members integer;
  v_active_members integer;
  v_first_member_id uuid;
  v_idempotency_seed text;
  v_timezone text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM family_members
    WHERE id = p_created_by AND active = true
  ) THEN
    RAISE EXCEPTION 'active family member required';
  END IF;
  IF length(trim(COALESCE(p_title, ''))) = 0 OR p_scheduled_at IS NULL THEN
    RAISE EXCEPTION 'valid reminder title and schedule are required';
  END IF;
  IF p_recurrence_rule IS NULL OR p_recurrence_rule NOT IN ('none', 'daily', 'weekly', 'monthly') THEN
    RAISE EXCEPTION 'invalid reminder recurrence rule';
  END IF;

  SELECT expected_members, COALESCE(NULLIF(timezone, ''), 'America/Argentina/Cordoba')
  INTO v_expected_members, v_timezone
  FROM family_settings WHERE id = 1;
  SELECT count(*) INTO v_active_members
  FROM family_members WHERE active = true;
  IF v_expected_members IS DISTINCT FROM 4 OR v_active_members <> 4 THEN
    RAISE EXCEPTION 'exactly four active family members are required';
  END IF;
  SELECT id INTO v_first_member_id
  FROM family_members WHERE active = true ORDER BY id LIMIT 1;

  IF p_metadata ? 'source_message_id' AND p_metadata ? 'reminder_index' THEN
    v_idempotency_seed := (p_metadata->>'source_message_id')
      || ':' || (p_metadata->>'reminder_index');
    PERFORM pg_advisory_xact_lock(hashtext(v_idempotency_seed));
    SELECT reminder_id INTO v_reminder_id
    FROM notification_deliveries
    WHERE idempotency_key =
      v_idempotency_seed || ':' || v_first_member_id::text || ':esp32'
    LIMIT 1;
    IF FOUND THEN
      RETURN v_reminder_id;
    END IF;
  END IF;

  INSERT INTO reminders (
    task_id, title, description, status, created_by,
    recurrence_rule, recurrence_timezone, metadata
  ) VALUES (
    p_task_id, trim(p_title), p_description, 'pending',
    p_created_by, p_recurrence_rule, v_timezone, COALESCE(p_metadata, '{}'::jsonb)
  )
  RETURNING id INTO v_reminder_id;

  INSERT INTO reminder_schedules (reminder_id, next_at, anchor_day)
  VALUES (v_reminder_id, p_scheduled_at, extract(day from p_scheduled_at AT TIME ZONE v_timezone)::integer);

  INSERT INTO notification_deliveries (
    reminder_id, member_id, channel, delivery_status, idempotency_key, attempts
  )
  SELECT v_reminder_id, id, 'esp32', 'pending',
         COALESCE(v_idempotency_seed, v_reminder_id::text)
           || ':' || id::text || ':esp32', 0
  FROM family_members
  WHERE active = true
  ON CONFLICT DO NOTHING;

  RETURN v_reminder_id;
END;
$function$;

CREATE OR REPLACE FUNCTION family_assistant.claim_due_notifications(
  p_member_id uuid,
  p_limit integer DEFAULT 5
)
RETURNS TABLE (
  delivery_id uuid,
  reminder_id uuid,
  title text,
  description text,
  scheduled_at timestamptz,
  metadata jsonb,
  attempts smallint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = family_assistant, pg_temp
AS $function$
DECLARE
  v_settings family_settings%ROWTYPE;
  v_local_time time;
  v_day_start timestamptz;
  v_count integer;
  v_delivery record;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM family_members
    WHERE id = p_member_id AND active = true
  ) THEN
    RAISE EXCEPTION 'active family member required';
  END IF;
  PERFORM family_assistant.enqueue_due_followups(25);
  SELECT * INTO v_settings FROM family_settings WHERE id = 1 FOR UPDATE;
  IF NOT FOUND OR NOT v_settings.proactive_enabled
      OR v_settings.max_proactive_messages_per_day = 0 THEN
    RETURN;
  END IF;
  UPDATE notification_deliveries d
  SET delivery_status = 'failed',
      last_error = COALESCE(d.last_error, 'notification claim expired after final attempt')
  WHERE d.member_id = p_member_id
    AND d.delivery_status = 'processing'
    AND d.attempts >= 5
    AND d.updated_at <= now() - interval '5 minutes';
  v_local_time := (now() AT TIME ZONE v_settings.timezone)::time;
  IF v_settings.quiet_hours_start IS NOT NULL
      AND v_settings.quiet_hours_end IS NOT NULL
      AND (
        (v_settings.quiet_hours_start <= v_settings.quiet_hours_end
          AND v_local_time >= v_settings.quiet_hours_start
          AND v_local_time < v_settings.quiet_hours_end)
        OR
        (v_settings.quiet_hours_start > v_settings.quiet_hours_end
          AND (v_local_time >= v_settings.quiet_hours_start
            OR v_local_time < v_settings.quiet_hours_end))
      ) THEN
    RETURN;
  END IF;
  v_day_start :=
    ((now() AT TIME ZONE v_settings.timezone)::date::timestamp
      AT TIME ZONE v_settings.timezone);

  FOR v_delivery IN
    SELECT d.id, d.reminder_id, r.title, r.description, s.next_at AS scheduled_at,
           r.metadata, d.attempts
    FROM notification_deliveries d
    JOIN reminders r ON r.id = d.reminder_id
    JOIN reminder_schedules s ON s.reminder_id = r.id
    WHERE d.member_id = p_member_id
      AND d.channel = 'esp32'
      AND (
        (d.delivery_status = 'pending'
          AND (d.last_error IS NULL OR d.updated_at <= now() -
            make_interval(secs => LEAST(30 * power(2, d.attempts::integer), 3600))))
        OR (d.delivery_status = 'processing'
          AND d.updated_at <= now() - interval '5 minutes')
      )
      AND r.status = 'pending'
      AND s.next_at <= now()
      AND d.attempts < 5
    ORDER BY s.next_at, d.created_at
    LIMIT LEAST(GREATEST(p_limit, 1), 20)
    FOR UPDATE OF d SKIP LOCKED
  LOOP
    SELECT count(*) INTO v_count
    FROM notification_deliveries
    WHERE member_id = p_member_id
      AND (
        (delivery_status IN ('sent', 'pending') AND sent_at >= v_day_start)
        OR (delivery_status = 'processing' AND updated_at >= v_day_start)
      );
    EXIT WHEN v_count >= v_settings.max_proactive_messages_per_day;

    UPDATE notification_deliveries d
    SET delivery_status = 'processing',
        attempts = d.attempts + 1,
        last_error = NULL
    WHERE d.id = v_delivery.id;
    delivery_id := v_delivery.id;
    reminder_id := v_delivery.reminder_id;
    title := v_delivery.title;
    description := v_delivery.description;
    scheduled_at := v_delivery.scheduled_at;
    metadata := v_delivery.metadata;
    attempts := v_delivery.attempts + 1;
    RETURN NEXT;
  END LOOP;
END;
$function$;

CREATE OR REPLACE FUNCTION family_assistant.ack_notification_delivery(
  p_delivery_id uuid,
  p_member_id uuid,
  p_success boolean,
  p_error text DEFAULT NULL
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = family_assistant, pg_temp
AS $function$
DECLARE
  v_reminder_id uuid;
  v_recurrence_rule text;
  v_recurrence_timezone text;
  v_scheduled_at timestamptz;
  v_next_scheduled_at timestamptz;
  v_local_scheduled_at timestamp without time zone;
  v_reminder_active boolean;
  v_interval interval;
  v_anchor_day integer;
  v_month_start timestamp without time zone;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM family_members
    WHERE id = p_member_id AND active = true
  ) THEN
    RAISE EXCEPTION 'active family member required';
  END IF;

  UPDATE notification_deliveries
  SET delivery_status = CASE
        WHEN p_success THEN 'sent'
        WHEN attempts >= 5 THEN 'failed'
        ELSE 'pending'
      END,
      sent_at = CASE WHEN p_success THEN now() ELSE NULL END,
      last_error = CASE WHEN p_success THEN NULL ELSE left(COALESCE(p_error, 'delivery failed'), 500) END
  WHERE id = p_delivery_id
    AND member_id = p_member_id
    AND delivery_status = 'processing'
  RETURNING reminder_id INTO v_reminder_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;

  IF p_success AND NOT EXISTS (
    SELECT 1 FROM notification_deliveries
    WHERE reminder_id = v_reminder_id
      AND delivery_status NOT IN ('sent', 'cancelled')
  ) THEN
    SELECT r.recurrence_rule, r.recurrence_timezone, s.next_at, s.anchor_day
    INTO v_recurrence_rule, v_recurrence_timezone, v_scheduled_at, v_anchor_day
    FROM reminders r JOIN reminder_schedules s ON s.reminder_id = r.id
    WHERE r.id = v_reminder_id AND r.status = 'pending'
    FOR UPDATE OF r, s;
    v_reminder_active := FOUND;

    IF v_reminder_active AND v_recurrence_rule IN ('daily', 'weekly', 'monthly') THEN
      v_interval := CASE v_recurrence_rule WHEN 'daily' THEN interval '1 day' WHEN 'monthly' THEN interval '1 month' ELSE interval '7 days' END;
      v_local_scheduled_at := v_scheduled_at AT TIME ZONE v_recurrence_timezone;
      LOOP
        IF v_recurrence_rule = 'monthly' THEN
          v_month_start := date_trunc('month', v_local_scheduled_at) + interval '1 month';
          v_local_scheduled_at := v_month_start
            + (least(v_anchor_day, extract(day from (v_month_start + interval '2 months - 1 day'))::integer) - 1) * interval '1 day'
            + (v_local_scheduled_at - date_trunc('day', v_local_scheduled_at));
        ELSE
          v_local_scheduled_at := v_local_scheduled_at + v_interval;
        END IF;
        v_next_scheduled_at := v_local_scheduled_at AT TIME ZONE v_recurrence_timezone;
        EXIT WHEN v_next_scheduled_at > now();
      END LOOP;

      UPDATE reminder_schedules SET next_at = v_next_scheduled_at
      WHERE reminder_id = v_reminder_id;

      UPDATE notification_deliveries
      SET delivery_status = 'pending',
          attempts = 0,
          last_error = NULL,
          sent_at = now(),
          updated_at = now()
      WHERE reminder_id = v_reminder_id AND delivery_status = 'sent';
    ELSIF v_reminder_active THEN
      UPDATE reminders SET status = 'sent'
      WHERE id = v_reminder_id AND status = 'pending';
    END IF;
  END IF;
  RETURN true;
END;
$function$;

CREATE OR REPLACE FUNCTION family_assistant.transition_family_task(
  p_task_id uuid,
  p_member_id uuid,
  p_new_status text,
  p_detail text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = family_assistant, pg_temp
AS $function$
DECLARE
  v_task tasks%ROWTYPE;
  v_event text;
  v_reminder_id uuid;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM family_members
    WHERE id = p_member_id AND active = true
  ) THEN
    RAISE EXCEPTION 'active family member required';
  END IF;
  IF p_new_status IS NULL
      OR p_new_status NOT IN ('pending', 'in_progress', 'completed', 'cancelled') THEN
    RAISE EXCEPTION 'invalid task status';
  END IF;
  SELECT * INTO v_task FROM tasks WHERE id = p_task_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'task not found';
  END IF;
  IF v_task.status = p_new_status THEN
    RETURN jsonb_build_object('task_id', p_task_id, 'changed', false);
  END IF;

  UPDATE notification_deliveries d
  SET delivery_status = 'cancelled', last_error = NULL
  FROM reminders r
  WHERE r.id = d.reminder_id
    AND r.task_id = p_task_id
    AND r.metadata->>'event' LIKE 'task_%'
    AND r.status IN ('pending', 'processing')
    AND d.delivery_status IN ('pending', 'processing');
  UPDATE reminders
  SET status = 'cancelled'
  WHERE task_id = p_task_id
    AND metadata->>'event' LIKE 'task_%'
    AND status IN ('pending', 'processing');

  UPDATE tasks
  SET status = p_new_status,
      completed_by = CASE WHEN p_new_status = 'completed' THEN p_member_id ELSE NULL END,
      completed_at = CASE WHEN p_new_status = 'completed' THEN now() ELSE NULL END
  WHERE id = p_task_id;

  INSERT INTO task_history (
    task_id, member_id, previous_status, new_status, detail
  ) VALUES (
    p_task_id, p_member_id, v_task.status, p_new_status, p_detail
  );

  IF p_new_status IN ('completed', 'cancelled') THEN
    UPDATE notification_deliveries d
    SET delivery_status = 'cancelled', last_error = NULL
    FROM reminders r
    WHERE r.id = d.reminder_id
      AND r.task_id = p_task_id
      AND r.metadata->>'event' IS NULL
      AND d.delivery_status IN ('pending', 'processing');
    UPDATE reminders
    SET status = 'cancelled'
    WHERE task_id = p_task_id
      AND metadata->>'event' IS NULL
      AND status IN ('pending', 'processing');
  ELSIF p_new_status IN ('pending', 'in_progress')
      AND v_task.status IN ('completed', 'cancelled') THEN
    UPDATE reminders
    SET status = 'pending'
    WHERE task_id = p_task_id
      AND metadata->>'event' IS NULL
      AND status = 'cancelled'
      AND EXISTS (SELECT 1 FROM reminder_schedules s WHERE s.reminder_id = reminders.id AND s.next_at > now());
    UPDATE notification_deliveries d
    SET delivery_status = 'pending', last_error = NULL, sent_at = NULL
    FROM reminders r
    WHERE r.id = d.reminder_id
      AND r.task_id = p_task_id
      AND r.metadata->>'event' IS NULL
      AND r.status = 'pending'
      AND d.delivery_status = 'cancelled';
  END IF;

  IF p_new_status = 'completed' THEN
    v_event := 'task_completed';
  ELSIF p_new_status IN ('pending', 'in_progress')
      AND v_task.status IN ('completed', 'cancelled') THEN
    v_event := 'task_reopened';
  ELSE
    v_event := NULL;
  END IF;

  IF v_event IS NOT NULL THEN
    v_reminder_id := family_assistant.create_family_reminder(
      p_task_id,
      CASE WHEN v_event = 'task_completed' THEN 'Tarea completada'
        ELSE 'Tarea reabierta' END,
      v_task.description,
      now(),
      p_member_id,
      jsonb_build_object('event', v_event)
    );
  END IF;

  RETURN jsonb_build_object(
    'task_id', p_task_id,
    'previous_status', v_task.status,
    'status', p_new_status,
    'changed', true
  );
END;
$function$;

-- Vista de lectura compatible con el formato del backend.
CREATE VIEW family_assistant.reminders_with_schedule WITH (security_invoker = true) AS
SELECT r.*, s.next_at AS scheduled_at
FROM family_assistant.reminders r
LEFT JOIN family_assistant.reminder_schedules s ON s.reminder_id = r.id;
GRANT SELECT ON family_assistant.reminder_schedules, family_assistant.reminders_with_schedule TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
