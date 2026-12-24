import { createSupabaseClient } from "../database/supabase.mjs";
import { normalizeFamilyRelation } from "../services/family_relations.service.mjs";
const db = createSupabaseClient({supabaseUrl:process.env.SUPABASE_URL,serviceRoleKey:process.env.SUPABASE_SERVICE_ROLE_KEY});
const norm = s => String(s||"").normalize("NFD").replace(/[\u0300-\u036f]/g,"").toLowerCase();
const members = await db.select("family_members",new URLSearchParams({select:"id,name",active:"eq.true"}));
const ids = new Set(members.map(m=>m.id));
const member = name => members.find(m=>norm(m.name)===norm(name))?.id;
const facts = [
 {source:"Gustavo",target:"Carina",relation:"SPOUSE_OF",message:"40a5bfe2-1920-4017-82f8-d711942bad31",words:["carina","esposa","gustavo"]},
 {source:"Gustavo",target:"Luisina",relation:"PARENT_OF",message:"f9c7b305-b598-48f4-a557-be25ce8f88e5",words:["luisina","mi hija","igual que yo"]},
 {source:"Gustavo",target:"Valentin",relation:"PARENT_OF",message:"8bc4a6b6-dd86-484e-bf01-f9ae89bcb1e4",words:["valentin","papa","gustavo"]},
];
const existing=await db.select("knowledge_relations",new URLSearchParams({select:"source_id,target_id,relation,metadata",source_type:"eq.family_member",target_type:"eq.family_member",limit:"1000"}));
for(const f of facts) {
 const r=normalizeFamilyRelation({sourceMemberId:member(f.source),targetMemberId:member(f.target),relation:f.relation,action:"ADD",confidence:1},ids);
 const source=(await db.select("messages",new URLSearchParams({select:"id,content,sender_member_id",id:"eq."+f.message,role:"eq.user",limit:"1"})))[0];
 if(!r || !source || (f.target === "Luisina" && source.sender_member_id !== member("Gustavo")) || !f.words.every(w=>norm(source.content).includes(w))) throw Error("Source verification failed for "+f.target);
 if(existing.some(e=>e.source_id===r.sourceMemberId && e.target_id===r.targetMemberId && e.relation===r.relation)) {
   console.log("Already present:",f.target); continue;
 }
 if(process.argv.includes("--apply")) await db.insert("knowledge_relations",{
   source_type:"family_member",source_id:r.sourceMemberId,relation:r.relation,target_type:"family_member",
   target_id:r.targetMemberId,confidence:1,metadata:{source_message_id:f.message,started_at:new Date().toISOString(),origin:"reviewed_source"},
 });
 console.log(process.argv.includes("--apply")?"Saved:":"Verified:",f.source,f.relation,f.target);
}
