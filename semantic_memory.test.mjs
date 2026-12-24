import test from "node:test";
import assert from "node:assert/strict";
import { cosineSimilarity, embedMemory, EMBEDDING_DIMENSIONS } from "./services/semantic_memory.service.mjs";
import { refreshMemorySummary } from "./services/conversation_memory.service.mjs";

test("cosine handles different lengths and zero vectors", () => {
  assert.equal(cosineSimilarity([1,0], [1,0]), 1);
  assert.equal(cosineSimilarity([1], [0]), 0);
  assert.equal(cosineSimilarity([1], [1,2]), 0);
  assert.equal(cosineSimilarity([NaN], [1]), 0);
});
test("embedding request uses retrieval task and validates dimensions", async () => {
  const vector = Array(EMBEDDING_DIMENSIONS).fill(0.1);
  const result = await embedMemory("bajo", { apiKey: "test", task: "RETRIEVAL_QUERY",
    fetchImpl: async (_, options) => {
      assert.equal(JSON.parse(options.body).taskType, "RETRIEVAL_QUERY");
      return Response.json({ embedding: { values: vector } });
    } });
  assert.equal(result.length, EMBEDDING_DIMENSIONS);
  await assert.rejects(embedMemory("x", { apiKey: "test", fetchImpl: async () => Response.json({ embedding: { values: [1] } }) }));
});
test("summary advances only after enough older messages and preserves cursor", async () => {
  const calls = [];
  const rows = Array.from({length: 8}, (_, i) => ({
    id: "00000000-0000-4000-8000-" + String(i).padStart(12,"0"),
    created_at: "2026-01-01T00:00:0" + i + ".000Z", role: "user", content: "dato " + i,
  }));
  const db = { async select(table, q) {
    if (table === "conversations") return [{ metadata: {} }];
    return q.get("order").includes("desc") ? Array(16).fill(rows[0]) : rows;
  }, async rpc(name, args) { calls.push({name,args}); } };
  await refreshMemorySummary(db, { conversationId: "c", memberId: "m", summarize: async () => "resumen" });
  assert.equal(calls[0].name, "save_conversation_memory_summary");
  assert.equal(calls[0].args.p_summary.text, "resumen");
  assert.equal(calls[0].args.p_expected_cursor, null);
});

test("semantic retrieval finds a related memory without lexical overlap", async () => {
  const { getMemories } = await import("./services/memory.service.mjs");
  const vector = Array(EMBEDDING_DIMENSIONS).fill(0); vector[0] = 1;
  const row = { id: "r", memory_scope: "FAMILY", content: "Practica golf.",
    importance: 4, confidence: 0.9, embedding_model: "gemini-embedding-001",
    embedding_content: "Practica golf.", semantic_embedding: vector };
  const db = { async select() { return [row]; } };
  const result = await getMemories(db, { memberId: "member", question: "¿Qué deporte practica?",
    semanticOptions: { apiKey: "test", fetchImpl: async () => Response.json({ embedding: { values: vector } }) } });
  assert.equal(result[0].id, "r");
  assert.equal(result[0].similarity, 1);
});
