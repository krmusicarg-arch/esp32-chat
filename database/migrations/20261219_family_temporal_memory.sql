BEGIN;
CREATE UNIQUE INDEX IF NOT EXISTS family_member_relation_unique
  ON family_assistant.knowledge_relations (source_id, relation, target_id)
  WHERE source_type = 'family_member' AND target_type = 'family_member';

CREATE OR REPLACE FUNCTION family_assistant.save_family_member_relation(
  p_source_id uuid, p_relation text, p_target_id uuid, p_source_message_id uuid,
  p_confidence numeric, p_action text
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE result_id uuid;
BEGIN
  IF p_source_id = p_target_id OR p_relation NOT IN ('SPOUSE_OF','PARENT_OF','SIBLING_OF')
    OR p_action NOT IN ('ADD','END') OR p_confidence NOT BETWEEN 0 AND 1 THEN
    RAISE EXCEPTION 'invalid family relation';
  END IF;
  IF (SELECT count(*) FROM family_assistant.family_members
      WHERE id IN (p_source_id,p_target_id) AND active = true) <> 2 THEN
    RAISE EXCEPTION 'two active members required';
  END IF;
  IF p_relation IN ('SPOUSE_OF','SIBLING_OF') AND p_source_id > p_target_id THEN
    RETURN family_assistant.save_family_member_relation(
      p_target_id,p_relation,p_source_id,p_source_message_id,p_confidence,p_action);
  END IF;
  IF p_action = 'END' THEN
    UPDATE family_assistant.knowledge_relations
    SET metadata = coalesce(metadata,'{}'::jsonb) || jsonb_build_object(
      'ended_at',now(),'ended_by_message_id',p_source_message_id,
      'events',coalesce(metadata->'events','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
        'action','END','at',now(),'source_message_id',p_source_message_id)))
    WHERE source_type='family_member' AND target_type='family_member'
      AND source_id=p_source_id AND target_id=p_target_id AND relation=p_relation
      AND NOT (coalesce(metadata,'{}'::jsonb) ? 'ended_at')
    RETURNING id INTO result_id;
    RETURN result_id;
  END IF;
  INSERT INTO family_assistant.knowledge_relations
    (source_type,source_id,relation,target_type,target_id,confidence,metadata)
  VALUES ('family_member',p_source_id,p_relation,'family_member',p_target_id,p_confidence,
    jsonb_build_object('source_message_id',p_source_message_id,'started_at',now()))
  ON CONFLICT (source_id,relation,target_id)
    WHERE source_type='family_member' AND target_type='family_member'
  DO UPDATE SET confidence=greatest(knowledge_relations.confidence,excluded.confidence),
    metadata=CASE WHEN knowledge_relations.metadata ? 'ended_at' THEN
      (knowledge_relations.metadata - 'ended_at' - 'ended_by_message_id') ||
      jsonb_build_object('last_restarted_by_message_id',p_source_message_id,'last_restarted_at',now(),
        'events',coalesce(knowledge_relations.metadata->'events','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
          'action','ADD','at',now(),'source_message_id',p_source_message_id)))
      ELSE knowledge_relations.metadata END
  RETURNING id INTO result_id;
  RETURN result_id;
END $$;

CREATE OR REPLACE FUNCTION family_assistant.save_temporal_family_memory(
  p_memory_id uuid, p_subject_member_id uuid, p_category text, p_content text,
  p_importance smallint, p_confidence numeric, p_source_message_id uuid,
  p_changed_by uuid, p_reason text, p_memory_scope text, p_subject_external_name text,
  p_change_kind text, p_effective_at timestamptz
) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE old_row family_assistant.memories%ROWTYPE; result_id uuid; effective timestamptz;
BEGIN
  effective := coalesce(p_effective_at,now());
  IF NOT EXISTS (SELECT 1 FROM family_assistant.family_members WHERE id=p_changed_by AND active=true) THEN
    RAISE EXCEPTION 'active family member required';
  END IF;
  IF p_change_kind = 'NEW' THEN
    result_id := family_assistant.save_scoped_family_memory(null,p_subject_member_id,p_category,p_content,
      p_importance,p_confidence,p_source_message_id,p_changed_by,p_reason,p_memory_scope,p_subject_external_name);
    IF p_effective_at IS NOT NULL THEN
      UPDATE family_assistant.memories SET valid_from=effective WHERE id=result_id;
    END IF;
    RETURN result_id;
  END IF;
  IF p_change_kind NOT IN ('CORRECTION','CHANGE','END') OR p_memory_id IS NULL THEN
    RAISE EXCEPTION 'invalid memory change';
  END IF;
  SELECT * INTO old_row FROM family_assistant.memories WHERE id=p_memory_id FOR UPDATE;
  IF NOT FOUND OR old_row.subject_member_id IS DISTINCT FROM p_subject_member_id
    OR old_row.subject_external_name IS DISTINCT FROM p_subject_external_name
    OR old_row.memory_scope IS DISTINCT FROM p_memory_scope THEN
    RAISE EXCEPTION 'memory subject or scope mismatch';
  END IF;
  IF old_row.metadata->>'transition_source_message_id' = p_source_message_id::text THEN
    RETURN coalesce((old_row.metadata->>'successor_id')::uuid,old_row.id);
  END IF;
  IF p_change_kind = 'CORRECTION' THEN
    result_id := family_assistant.save_scoped_family_memory(p_memory_id,p_subject_member_id,p_category,p_content,
      p_importance,p_confidence,p_source_message_id,p_changed_by,p_reason,p_memory_scope,p_subject_external_name);
    UPDATE family_assistant.memories SET valid_from=old_row.valid_from,valid_until=old_row.valid_until,
      metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('corrections',
        coalesce(old_row.metadata->'corrections','[]'::jsonb)||jsonb_build_array(jsonb_build_object(
          'previous_source_message_id',old_row.source_message_id,'source_message_id',p_source_message_id,
          'previous_provided_by_member_id',old_row.metadata->>'provided_by_member_id','at',now())))
      WHERE id=result_id;
    RETURN result_id;
  END IF;
  IF effective < old_row.valid_from OR (old_row.valid_until IS NOT NULL AND effective > old_row.valid_until) THEN
    RAISE EXCEPTION 'change outside memory validity';
  END IF;
  IF p_change_kind = 'CHANGE' THEN
    result_id := family_assistant.save_scoped_family_memory(null,p_subject_member_id,p_category,p_content,
      p_importance,p_confidence,p_source_message_id,p_changed_by,p_reason,p_memory_scope,p_subject_external_name);
    UPDATE family_assistant.memories SET valid_from=effective,
      metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object('supersedes_id',p_memory_id)
      WHERE id=result_id;
  ELSE
    result_id := p_memory_id;
  END IF;
  UPDATE family_assistant.memories SET valid_until=effective,
    metadata=coalesce(metadata,'{}'::jsonb)||jsonb_build_object(
      'transition_source_message_id',p_source_message_id,'successor_id',
      CASE WHEN p_change_kind='CHANGE' THEN result_id ELSE null END)
    WHERE id=p_memory_id;
  INSERT INTO family_assistant.memory_versions(memory_id,previous_content,new_content,changed_by,reason)
    VALUES(p_memory_id,old_row.content,CASE WHEN p_change_kind='CHANGE' THEN p_content ELSE old_row.content END,
      p_changed_by,coalesce(p_reason,p_change_kind));
  RETURN result_id;
END $$;
COMMIT;
