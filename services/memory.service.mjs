import { isBirthdayContent } from "./birthday_terms.mjs";
import { embedMemory, cosineSimilarity, EMBEDDING_MODEL, indexMemory } from "./semantic_memory.service.mjs";
export const MEMORY_CATEGORIES = new Set([
  "IDENTITY",
  "LIKES",
  "PREFERENCES",
  "FAMILY",
  "EXPERIENCES",
  "GOALS",
  "ROUTINES",
  "IMPORTANT_EVENTS",
  "EMOTIONAL_CONTEXT",
]);

const STOP_WORDS = new Set([
  "a", "al", "de", "del", "el", "en", "es", "la", "las", "los", "mi", "mis",
  "por", "que", "se", "su", "un", "una", "y",
]);
const MIN_MEMORY_CONFIDENCE = 0.65;
const MIN_MEMORY_RELEVANCE = 8;

function terms(value) {
  const result = new Set(String(value).toLocaleLowerCase("es-AR")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .match(/[\p{L}\p{N}]{3,}/gu)
    ?.filter((term) => !STOP_WORDS.has(term)) || []);
  const topics = [
    ["musica","musical","cancion","canciones","rock","jazz","instrumento","guitarra","bajo","bateria","banda","ensayo","metal"],
    ["comida","comer","alimentos","alimentacion","cocinar","cocina"],
    ["cumple","cumpleanos","cumpleanios","nacimiento"],
    ["pelicula","peliculas","cine","serie","series"],
    ["estudia","estudian","estudio","estudios","estudiar","carrera","universidad","facultad","sistemas"],
  ];
  for (const [index, words] of topics.entries()) {
    if (words.some(word => result.has(word))) result.add("topic_" + index);
  }
  return result;
}


function normalized(value) {
  return String(value || "").toLocaleLowerCase("es-AR")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export async function getMemories(supabase, {
  question, history = [], memberId, members = [], relatedMemberIds = [], candidateMode = false, semanticOptions = null, limit = 30, now = new Date(),
}) {
  if (!memberId) return [];
  const followUp = /^(?:[¿?]\s*)?(?:y\b|[eé]l\b|ella\b|eso\b|ese\b|esa\b|lo\b|la\b|los\b|las\b|cu[aá]l\b|qui[eé]n\b|d[oó]nde\b|cu[aá]ndo\b|cu[aá]nto\b)/i
    .test(String(question || "").trim());
  const previous = followUp ? history.slice(-2).map(t => t.question + " " + t.answer).join(" ") : "";
  const text = normalized(question + " " + previous);
  const mentioned = members.filter(m => {
    const name = normalized(m.name).trim();
    return name && (" " + text.replace(/[^a-z0-9]+/g, " ") + " ").includes(" " + name + " ");
  }).map(m => m.id);
  const subjects = [...new Set([memberId, ...mentioned, ...relatedMemberIds.filter(id => members.some(m => m.id === id))])];
  const historical = !candidateMode && /\b(?:antes|anteriormente|solia|solia|historia|historico|historica|cambio|cambios|en el pasado)\b/.test(normalized(question));
  const semantic = Boolean(semanticOptions?.apiKey && !candidateMode);
  const select = "id,subject_member_id,subject_external_name,memory_scope,category,content,importance,confidence,source_message_id,valid_from,valid_until,metadata"
    + (semantic ? ",semantic_embedding,embedding_model,embedding_content" : "");
  const base = () => new URLSearchParams({
    select, active: "eq.true",
    ...(!historical ? { or: "(valid_until.is.null,valid_until.gt." + now.toISOString() + ")" } : {}),
    order: "importance.desc,confidence.desc,valid_from.desc", limit: String(semantic ? Math.max(limit, 200) : limit),
  });
  const family = base();
  family.set("memory_scope", "eq.FAMILY");
  const personal = base();
  personal.set("memory_scope", "eq.PERSONAL");
  personal.set("subject_member_id", "in.(" + subjects.join(",") + ")");
  const external = base();
  external.set("memory_scope", "eq.PERSONAL");
  external.set("subject_external_name", "not.is.null");
  const [familyRows, personalRows, externalRows] = await Promise.all([
    supabase.select("memories", family), supabase.select("memories", personal), supabase.select("memories", external),
  ]);
  const queryTerms = terms(question + " " + previous);
  for (const member of members) for (const word of terms(member.name)) queryTerms.delete(word);
  const birthday = /\bcumple(?:n|anos)?\b/.test(text);
  const recall = /\b(?:recorda|recordas|recuerdo|recuerdos|sabes|gustos|datos de mi|que sabes de|que recordas)\b/.test(text);
  const externalMentioned = row => {
    const name = normalized(row.subject_external_name).trim();
    return Boolean(name && (" " + text.replace(/[^a-z0-9]+/g, " ") + " ").includes(" " + name + " "));
  };
  const unique = new Map([...familyRows, ...personalRows, ...externalRows].map(row => [row.id, row]));
  const rows = [...unique.values()].filter(row => !isBirthdayContent(row.content) &&
    (row.memory_scope === "FAMILY" || (row.memory_scope === "PERSONAL" && (subjects.includes(row.subject_member_id) || (!row.subject_member_id && externalMentioned(row)))))
    && row.active !== false && Number(row.confidence ?? 0) >= MIN_MEMORY_CONFIDENCE
    && (historical || !row.valid_until || new Date(row.valid_until) > now)
    && (!row.valid_from || new Date(row.valid_from) <= now)
  );
  if (candidateMode) return rows.slice(0, limit);
  let queryVector = null;
  if (semantic && rows.some(r => r.embedding_model === EMBEDDING_MODEL && r.embedding_content === r.content)) {
    try { queryVector = await embedMemory(question + " " + previous, { ...semanticOptions, task: "RETRIEVAL_QUERY" }); }
    catch { console.warn("[Memory] semantic query unavailable; using text matching"); }
  }
  return rows.map(row => {
    const contentTerms = terms(row.content);
    const overlap = [...queryTerms].filter(t => contentTerms.has(t)).length;
    const score = overlap * 4 + Number(row.importance || 3) + Number(row.confidence || 0) * 2;
    const similarity = queryVector && row.embedding_model === EMBEDDING_MODEL && row.embedding_content === row.content
      ? cosineSimilarity(queryVector, row.semantic_embedding) : 0;
    return { ...row, overlap, similarity, relevance: score + Math.max(0, similarity) * 8 };
  }).filter(row => birthday
    ? /\bcumple(?:n|anos)?\b/.test(normalized(row.content))
    : recall ? row.relevance >= 6.5 : (row.overlap > 0 && row.relevance >= MIN_MEMORY_RELEVANCE) || row.similarity >= 0.70)
    .sort((a,b) => b.relevance - a.relevance).slice(0, Math.min(8, limit));
}

export async function getBirthdays(supabase, { limit = 20 } = {}) {
  const query = new URLSearchParams({
    select: "id,subject_member_id,category,content,importance,confidence",
    active: "eq.true",
    category: "in.(IMPORTANT_EVENTS,FAMILY)",
    content: "ilike.*cumple*",
    order: "valid_from.desc",
    limit: String(limit),
  });
  return supabase.select("memories", query);
}

export async function getPreferences(supabase, { memberId, limit = 8 }) {
  const query = new URLSearchParams({
    select: "category,value,confidence,source_message_id",
    member_id: `eq.${memberId}`,
    active: "eq.true",
    order: "confidence.desc,updated_at.desc",
    limit: String(limit),
  });
  return supabase.select("preferences", query);
}

export async function getEmotionalContext(supabase, { memberId, limit = 3 }) {
  const query = new URLSearchParams({
    select: "situation,context,status,last_update",
    member_id: `eq.${memberId}`,
    status: "eq.active",
    order: "last_update.desc",
    limit: String(limit),
  });
  return supabase.select("emotional_context", query);
}

export async function saveMemories(supabase, {
  memberId,
  sourceMessageId,
  memories,
  embeddingOptions = null,
}) {
  for (const memory of memories) {
    if (isBirthdayContent(memory.content)) continue;
    const temporal = Boolean((memory.memoryId && ["CORRECTION","CHANGE","END"].includes(memory.changeKind)) || (!memory.memoryId && memory.effectiveAt));
    const id = await supabase.rpc(temporal ? "save_temporal_family_memory" : "save_scoped_family_memory", {
      p_memory_id: memory.memoryId || null,
      ...(temporal ? { p_change_kind: memory.changeKind, p_effective_at: memory.effectiveAt || null } : {}),
      p_memory_scope: memory.scope,
      p_subject_external_name: memory.subjectExternalName || null,
      p_subject_member_id: memory.subjectMemberId || null,
      p_category: memory.category,
      p_content: memory.content,
      p_importance: memory.importance,
      p_confidence: memory.confidence,
      p_source_message_id: sourceMessageId,
      p_changed_by: memberId,
      p_reason: memory.reason || "Dato nuevo compartido en conversación",
    });
    if (typeof id === "string" && memory.changeKind !== "END" && embeddingOptions?.apiKey) {
      try { await indexMemory(supabase, { id, content: memory.content }, embeddingOptions); }
      catch { console.warn("[Memory] embedding could not be stored"); }
    }
  }
}

export async function savePreferences(supabase, {
  memberId,
  sourceMessageId,
  preferences,
}) {
  for (const preference of preferences) {
    await supabase.rpc("save_family_preference", {
      p_member_id: preference.subjectMemberId || memberId,
      p_category: preference.category,
      p_value: preference.value,
      p_confidence: preference.confidence,
      p_source_message_id: sourceMessageId,
    });
  }
}

export async function saveEmotionalContext(supabase, {
  memberId,
  sourceMessageId,
  entries,
}) {
  for (const entry of entries) {
    await supabase.rpc("save_family_emotional_context", {
      p_member_id: entry.subjectMemberId || memberId,
      p_situation: entry.situation,
      p_context: entry.context,
      p_source_message_id: sourceMessageId,
    });
  }
}
