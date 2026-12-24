BEGIN;
ALTER TABLE family_assistant.memories
  ADD COLUMN IF NOT EXISTS semantic_embedding jsonb,
  ADD COLUMN IF NOT EXISTS embedding_model text,
  ADD COLUMN IF NOT EXISTS embedding_content text;

CREATE OR REPLACE FUNCTION family_assistant.save_conversation_memory_summary(
  p_conversation_id uuid, p_member_id uuid, p_expected_cursor text,
  p_summary jsonb
) RETURNS boolean
LANGUAGE plpgsql
AS $$
DECLARE changed integer;
BEGIN
  UPDATE family_assistant.conversations
  SET metadata = coalesce(metadata, '{}'::jsonb) || jsonb_build_object('robertito_summary', p_summary)
  WHERE id = p_conversation_id AND member_id = p_member_id
    AND (metadata->'robertito_summary'->>'cursor') IS NOT DISTINCT FROM p_expected_cursor;
  GET DIAGNOSTICS changed = ROW_COUNT;
  RETURN changed = 1;
END $$;
COMMIT;
