const RELATIONS = new Set(["SPOUSE_OF", "PARENT_OF", "CHILD_OF", "SIBLING_OF"]);
export function normalizeFamilyRelation(value, memberIds) {
  if (!value || !memberIds.has(value.sourceMemberId) || !memberIds.has(value.targetMemberId)
    || value.sourceMemberId === value.targetMemberId || !RELATIONS.has(value.relation)
    || !["ADD","END"].includes(value.action) || !Number.isFinite(value.confidence)
    || value.confidence < 0.65 || value.confidence > 1) return null;
  let { sourceMemberId: source, targetMemberId: target, relation } = value;
  if (relation === "CHILD_OF") { [source,target] = [target,source]; relation = "PARENT_OF"; }
  if (["SPOUSE_OF","SIBLING_OF"].includes(relation) && source > target) [source,target] = [target,source];
  return { sourceMemberId: source, targetMemberId: target, relation, action: value.action, confidence: value.confidence };
}
export async function getFamilyRelations(supabase, members) {
  const ids = new Set(members.map(m => m.id));
  const rows = await supabase.select("knowledge_relations", new URLSearchParams({
    select: "source_id,target_id,relation,confidence,metadata", source_type: "eq.family_member",
    target_type: "eq.family_member", limit: "100",
  }));
  const names = new Map(members.map(m => [m.id,m.name]));
  return rows.filter(r => ids.has(r.source_id) && ids.has(r.target_id) && !r.metadata?.ended_at
    && ["SPOUSE_OF","PARENT_OF","SIBLING_OF"].includes(r.relation))
    .map(r => ({ source: names.get(r.source_id), target: names.get(r.target_id), relation: r.relation }));
}
export async function saveFamilyRelations(supabase, { relations, sourceMessageId }) {
  for (const r of relations) await supabase.rpc("save_family_member_relation", {
    p_source_id: r.sourceMemberId, p_target_id: r.targetMemberId, p_relation: r.relation,
    p_action: r.action, p_confidence: r.confidence, p_source_message_id: sourceMessageId,
  });
}
export function relatedMemberIds(question, memberId, members, relations) {
  const q=String(question||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
  const byName=new Map(members.map(m=>[m.name,m.id]));
  const result=new Set();
  for(const r of relations) {
    const a=byName.get(r.source), b=byName.get(r.target);
    if(!a || !b) continue;
    if(r.relation==="PARENT_OF" && a===memberId && /\b(?:mis? (?:hijos?|hijas?)|mis descendientes)\b/.test(q)) result.add(b);
    if(r.relation==="PARENT_OF" && b===memberId && /\b(?:mis? (?:padres?|papas?|mamas?|madre|padre))\b/.test(q)) result.add(a);
    if(r.relation==="SPOUSE_OF" && (a===memberId||b===memberId) && /\bmi (?:espos[oa]|pareja|marido|conyuge)\b/.test(q)) result.add(a===memberId?b:a);
    if(r.relation==="SIBLING_OF" && (a===memberId||b===memberId) && /\bmis? herman[oa]s?\b/.test(q)) result.add(a===memberId?b:a);
  }
  return [...result];
}
