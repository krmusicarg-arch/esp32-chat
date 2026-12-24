import test from "node:test";
import assert from "node:assert/strict";
import { normalizeFamilyRelation, relatedMemberIds, getFamilyRelations } from "./services/family_relations.service.mjs";
import { saveMemories, getMemories } from "./services/memory.service.mjs";
test("normalizes inverse parent and symmetric spouse relations", () => {
 const ids=new Set(["a","b"]);
 assert.deepEqual(normalizeFamilyRelation({sourceMemberId:"b",targetMemberId:"a",relation:"CHILD_OF",action:"ADD",confidence:1},ids),
   {sourceMemberId:"a",targetMemberId:"b",relation:"PARENT_OF",action:"ADD",confidence:1});
 assert.equal(normalizeFamilyRelation({sourceMemberId:"a",targetMemberId:"a",relation:"SPOUSE_OF",action:"ADD",confidence:1},ids),null);
});
test("kinship questions select the related member only", () => {
 const members=[{id:"a",name:"Gustavo"},{id:"b",name:"Luisina"},{id:"c",name:"Carina"}];
 const relations=[{source:"Gustavo",target:"Luisina",relation:"PARENT_OF"},{source:"Carina",target:"Gustavo",relation:"SPOUSE_OF"}];
 assert.deepEqual(relatedMemberIds("¿Qué estudian mis hijos?", "a", members, relations),["b"]);
 assert.deepEqual(relatedMemberIds("¿A qué se dedica mi esposa?", "a", members, relations),["c"]);
});
test("temporal changes use the temporal RPC and preserve the source", async () => {
 const calls=[]; const db={async rpc(name,args){calls.push({name,args});return "id";}};
 await saveMemories(db,{memberId:"a",sourceMessageId:"message",memories:[{
   memoryId:"old",scope:"PERSONAL",subjectMemberId:"b",category:"LIKES",content:"Nueva banda",
   importance:4,confidence:1,changeKind:"CHANGE",effectiveAt:"2026-12-01T12:00:00Z"
 }]});
 assert.equal(calls[0].name,"save_temporal_family_memory");
 assert.equal(calls[0].args.p_change_kind,"CHANGE");
 assert.equal(calls[0].args.p_source_message_id,"message");
});
test("explicit historical queries can retrieve expired facts", async () => {
 const row={id:"m",memory_scope:"PERSONAL",subject_member_id:"a",content:"Carina cantaba en una banda.",
 confidence:1,importance:4,valid_until:"2025-01-01T00:00:00Z"};
 const db={async select(){return [row];}};
 assert.equal((await getMemories(db,{memberId:"a",question:"¿Cantaba en una banda antes?",now:new Date("2026-01-01")})).length,1);
 assert.equal((await getMemories(db,{memberId:"a",question:"¿Canta en una banda?",now:new Date("2026-01-01")})).length,0);
});
test("ended relations are omitted", async () => {
 const db={async select(){return [{source_id:"a",target_id:"b",relation:"SPOUSE_OF",metadata:{ended_at:"2025-01-01"}}];}};
 assert.deepEqual(await getFamilyRelations(db,[{id:"a",name:"A"},{id:"b",name:"B"}]),[]);
});
