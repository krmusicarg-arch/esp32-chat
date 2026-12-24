export async function getMemorySummary(supabase, { conversationId, memberId }) {
  if (!conversationId) return null;
  const rows = await supabase.select("conversations", new URLSearchParams({
    select: "metadata", id: "eq." + conversationId, member_id: "eq." + memberId, limit: "1",
  }));
  const summary = rows[0]?.metadata?.robertito_summary;
  return typeof summary?.text === "string" ? summary : null;
}

export async function refreshMemorySummary(supabase, { conversationId, memberId, summarize }) {
  const prior = await getMemorySummary(supabase, { conversationId, memberId });
  const base = () => new URLSearchParams({
    select: "id,role,content,created_at", conversation_id: "eq." + conversationId,
    role: "in.(user,assistant)",
  });
  const recent = base();
  recent.set("order", "created_at.desc,id.desc");
  recent.set("limit", "16");
  const last = await supabase.select("messages", recent);
  if (last.length < 16 || !last[15]?.created_at) return;
  const older = base();
  older.set("order", "created_at.asc,id.asc");
  older.set("limit", "40");
  older.set("created_at", "lt." + last[15].created_at);
  if (prior?.cursor) {
    const [time, id] = prior.cursor.split("|");
    if (!time || !/^[0-9a-f-]{36}$/i.test(id || "") || !/^\d{4}-\d\d-\d\dT[\d:.+Z-]+$/.test(time)) return;
    older.set("or", "(created_at.gt." + time + ",and(created_at.eq." + time + ",id.gt." + id + "))");
  }
  const rows = await supabase.select("messages", older);
  if (rows.length < 8) return;
  const text = await summarize({
    previous: prior?.text || "",
    messages: rows.map(({ role, content }) => ({ role, content: String(content).slice(0, 1800) })),
  });
  if (typeof text !== "string" || !text.trim()) return;
  const end = rows[rows.length - 1];
  await supabase.rpc("save_conversation_memory_summary", {
    p_conversation_id: conversationId, p_member_id: memberId,
    p_expected_cursor: prior?.cursor || null,
    p_summary: { text: text.trim().slice(0, 4000), cursor: end.created_at + "|" + end.id },
  });
}
