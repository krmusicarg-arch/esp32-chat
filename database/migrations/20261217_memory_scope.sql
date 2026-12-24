-- Preserve existing records as unclassified until reviewed.
BEGIN;
ALTER TABLE family_assistant.memories
  ADD COLUMN IF NOT EXISTS memory_scope text,
  ADD COLUMN IF NOT EXISTS subject_external_name text;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'memories_scope_values'
    AND conrelid = 'family_assistant.memories'::regclass) THEN
    ALTER TABLE family_assistant.memories ADD CONSTRAINT memories_scope_values
      CHECK (memory_scope IS NULL OR memory_scope IN ('PERSONAL', 'FAMILY'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS memories_scope_subject_active_idx
  ON family_assistant.memories (memory_scope, subject_member_id, importance DESC)
  WHERE active = true;

CREATE OR REPLACE FUNCTION family_assistant.save_scoped_family_memory(
  p_memory_id uuid, p_subject_member_id uuid, p_category text, p_content text,
  p_importance smallint, p_confidence numeric, p_source_message_id uuid,
  p_changed_by uuid, p_reason text, p_memory_scope text, p_subject_external_name text
) RETURNS uuid
LANGUAGE plpgsql
AS $$
DECLARE
  v_id uuid;
BEGIN
  IF p_memory_scope IS NULL OR p_memory_scope NOT IN ('PERSONAL', 'FAMILY') THEN
    RAISE EXCEPTION 'invalid memory scope';
  END IF;
  IF p_memory_scope = 'PERSONAL' AND p_subject_member_id IS NULL AND nullif(trim(p_subject_external_name), '') IS NULL THEN
    RAISE EXCEPTION 'personal memory requires a member or external subject';
  END IF;
  IF p_subject_member_id IS NOT NULL AND nullif(trim(p_subject_external_name), '') IS NOT NULL THEN
    RAISE EXCEPTION 'choose a family member or external subject';
  END IF;
  v_id := family_assistant.save_family_memory(
    p_memory_id, p_subject_member_id, p_category, p_content, p_importance,
    p_confidence, p_source_message_id, p_changed_by, p_reason
  );
  UPDATE family_assistant.memories
    SET memory_scope = p_memory_scope,
        subject_external_name = nullif(trim(p_subject_external_name), '')
    WHERE id = v_id;
  RETURN v_id;
END $$;
COMMIT;
