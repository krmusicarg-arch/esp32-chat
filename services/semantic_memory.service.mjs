export const EMBEDDING_MODEL = "gemini-embedding-001";
export const EMBEDDING_DIMENSIONS = 768;

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length || !a.length) return 0;
  let dot = 0, aa = 0, bb = 0;
  for (let i = 0; i < a.length; i++) {
    if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) return 0;
    dot += a[i] * b[i]; aa += a[i] ** 2; bb += b[i] ** 2;
  }
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0;
}

export async function embedMemory(text, { apiKey, task = "RETRIEVAL_DOCUMENT", fetchImpl = fetch } = {}) {
  if (!apiKey || !String(text || "").trim()) return null;
  const response = await fetchImpl("https://generativelanguage.googleapis.com/v1beta/models/" + EMBEDDING_MODEL + ":embedContent", {
    method: "POST",
    headers: { "content-type": "application/json", "x-goog-api-key": apiKey },
    body: JSON.stringify({
      model: "models/" + EMBEDDING_MODEL,
      content: { parts: [{ text: String(text).slice(0, 8000) }] },
      taskType: task, outputDimensionality: EMBEDDING_DIMENSIONS,
    }),
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("Embedding request failed: " + response.status);
  const values = (await response.json())?.embedding?.values;
  if (!Array.isArray(values) || values.length !== EMBEDDING_DIMENSIONS || !values.every(Number.isFinite)) {
    throw new Error("Invalid embedding");
  }
  return values;
}

export async function indexMemory(supabase, row, options) {
  const vector = await embedMemory(row.content, options);
  if (!vector) return false;
  const query = new URLSearchParams({ id: "eq." + row.id, content: "eq." + row.content });
  await supabase.update("memories", query, {
    semantic_embedding: vector, embedding_model: EMBEDDING_MODEL, embedding_content: row.content,
  });
  return true;
}
