/**
 * Embedding Service — Generates embeddings via Azure OpenAI / OpenAI and stores in pgvector.
 *
 * Supports batch embedding, vector insert/update, and similarity search.
 * Gracefully degrades when no embedding model is configured.
 */

import { prisma } from "./prisma.js";
import { logger } from "./logger.js";

// ========================== Config ==========================

const LLM_TYPE = (process.env.LLM_TYPE || "openai").toLowerCase();
const LLM_BASE_URL = (process.env.LLM_BASE_URL || "http://localhost:4000").replace(/\/+$/, "");
const LLM_API_KEY = process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "";
const LLM_API_VERSION = process.env.LLM_API_VERSION || "2025-01-01-preview";
const IS_AZURE = LLM_TYPE === "azure";

const EMBEDDING_MODEL = process.env.EMBEDDING_MODEL || "text-embedding-3-small";
const EMBEDDING_DIMENSIONS = parseInt(process.env.EMBEDDING_DIMENSIONS || "1536", 10);
const EMBEDDING_BATCH_SIZE = 20; // texts per API call

let vectorStoreReady = false;

// ========================== Types ==========================

export interface EmbeddingResult {
  index: number;
  embedding: number[];
}

export interface SimilarChunk {
  id: string;
  fileId: string;
  content: string;
  chunkType: string;
  startLine: number;
  endLine: number;
  similarity: number;
  filePath?: string;
}

// ========================== Init ==========================

/**
 * Ensure pgvector extension and embedding column exist.
 * Safe to call multiple times — uses IF NOT EXISTS.
 */
export async function initVectorStore(): Promise<boolean> {
  if (vectorStoreReady) return true;

  try {
    // Create pgvector extension
    await prisma.$executeRawUnsafe(`CREATE EXTENSION IF NOT EXISTS vector`);

    // Add embedding column if it doesn't exist
    await prisma.$executeRawUnsafe(
      `ALTER TABLE code_chunks ADD COLUMN IF NOT EXISTS embedding vector(${EMBEDDING_DIMENSIONS})`
    );

    // Create HNSW index for fast cosine similarity search
    await prisma.$executeRawUnsafe(
      `CREATE INDEX IF NOT EXISTS code_chunks_embedding_idx ON code_chunks USING hnsw (embedding vector_cosine_ops)`
    );

    vectorStoreReady = true;
    logger.info("Vector store initialized", { dimensions: EMBEDDING_DIMENSIONS });
    return true;
  } catch (err) {
    logger.warn("Vector store init failed — embeddings disabled", { error: (err as Error).message });
    return false;
  }
}

// ========================== Embedding Generation ==========================

/**
 * Check if embedding generation is available.
 */
export function isEmbeddingEnabled(): boolean {
  return !!EMBEDDING_MODEL && !!LLM_API_KEY;
}

/**
 * Generate embeddings for a batch of texts.
 * Returns array of { index, embedding } matching input order.
 */
export async function generateEmbeddings(texts: string[]): Promise<EmbeddingResult[]> {
  if (texts.length === 0) return [];
  if (!isEmbeddingEnabled()) {
    logger.warn("Embedding model not configured — skipping");
    return [];
  }

  const allResults: EmbeddingResult[] = [];

  // Process in batches
  for (let i = 0; i < texts.length; i += EMBEDDING_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBEDDING_BATCH_SIZE);

    // Truncate individually — embedding models have context limits (~8191 tokens)
    const truncated = batch.map(t => t.slice(0, 30000));

    let url: string;
    let headers: Record<string, string>;

    if (IS_AZURE) {
      url = `${LLM_BASE_URL}/openai/deployments/${EMBEDDING_MODEL}/embeddings?api-version=${LLM_API_VERSION}`;
      headers = { "Content-Type": "application/json", "api-key": LLM_API_KEY };
    } else {
      url = `${LLM_BASE_URL}/v1/embeddings`;
      headers = { "Content-Type": "application/json", Authorization: `Bearer ${LLM_API_KEY}` };
    }

    const payload: Record<string, unknown> = {
      input: truncated,
      dimensions: EMBEDDING_DIMENSIONS,
    };
    if (!IS_AZURE) {
      payload.model = EMBEDDING_MODEL;
    }

    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const body = await res.text();
        logger.error("Embedding API error", { status: res.status, body: body.slice(0, 300) });
        continue; // Skip this batch, don't fail everything
      }

      const data = await res.json() as {
        data: Array<{ embedding: number[]; index: number }>;
        usage?: { prompt_tokens?: number; total_tokens?: number };
      };

      for (const item of data.data) {
        allResults.push({
          index: i + item.index,
          embedding: item.embedding,
        });
      }

      logger.debug("Embedding batch generated", {
        batch: Math.floor(i / EMBEDDING_BATCH_SIZE) + 1,
        count: data.data.length,
        tokens: data.usage?.total_tokens,
      });
    } catch (err) {
      logger.error("Embedding API call failed", { error: (err as Error).message, batchStart: i });
    }
  }

  return allResults;
}

/**
 * Generate a single embedding for a query text (used for similarity search).
 */
export async function generateQueryEmbedding(text: string): Promise<number[] | null> {
  const results = await generateEmbeddings([text]);
  return results.length > 0 ? results[0].embedding : null;
}

// ========================== Storage ==========================

/**
 * Store embeddings for code chunks in pgvector.
 * @param chunkEmbeddings Array of { chunkId, embedding } pairs
 */
export async function storeEmbeddings(
  chunkEmbeddings: Array<{ chunkId: string; embedding: number[] }>
): Promise<number> {
  if (!vectorStoreReady) {
    const ok = await initVectorStore();
    if (!ok) return 0;
  }

  let stored = 0;
  for (const { chunkId, embedding } of chunkEmbeddings) {
    try {
      const vectorStr = `[${embedding.join(",")}]`;
      await prisma.$executeRawUnsafe(
        `UPDATE code_chunks SET embedding = $1::vector WHERE id = $2`,
        vectorStr, chunkId
      );
      stored++;
    } catch (err) {
      logger.warn("Failed to store embedding", { chunkId, error: (err as Error).message });
    }
  }

  return stored;
}

// ========================== Search ==========================

/**
 * Find similar code chunks using cosine similarity.
 * @param projectId Scope search to this project
 * @param queryEmbedding The query vector
 * @param limit Maximum results
 * @param minSimilarity Minimum cosine similarity threshold (0-1)
 */
export async function searchSimilarChunks(
  projectId: string,
  queryEmbedding: number[],
  limit = 10,
  minSimilarity = 0.5,
): Promise<SimilarChunk[]> {
  if (!vectorStoreReady) {
    const ok = await initVectorStore();
    if (!ok) return [];
  }

  try {
    const vectorStr = `[${queryEmbedding.join(",")}]`;

    const results = await prisma.$queryRawUnsafe<Array<{
      id: string;
      file_id: string;
      content: string;
      chunk_type: string;
      start_line: number;
      end_line: number;
      similarity: number;
    }>>(
      `SELECT c.id, c.file_id, c.content, c.chunk_type, c.start_line, c.end_line,
              1 - (c.embedding <=> $1::vector) AS similarity
       FROM code_chunks c
       WHERE c.project_id = $2
         AND c.embedding IS NOT NULL
         AND 1 - (c.embedding <=> $1::vector) >= $3
       ORDER BY c.embedding <=> $1::vector
       LIMIT $4`,
      vectorStr, projectId, minSimilarity, limit
    );

    return results.map(r => ({
      id: r.id,
      fileId: r.file_id,
      content: r.content,
      chunkType: r.chunk_type,
      startLine: r.start_line,
      endLine: r.end_line,
      similarity: r.similarity,
    }));
  } catch (err) {
    logger.error("Vector search failed", { error: (err as Error).message });
    return [];
  }
}

/**
 * Search for similar chunks using a text query.
 * Generates embedding for the query, then searches.
 */
export async function searchByText(
  projectId: string,
  queryText: string,
  limit = 10,
): Promise<SimilarChunk[]> {
  const embedding = await generateQueryEmbedding(queryText);
  if (!embedding) return [];
  return searchSimilarChunks(projectId, embedding, limit);
}
