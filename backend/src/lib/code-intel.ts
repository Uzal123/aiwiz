/**
 * Code Intelligence Orchestrator — Parse → Chunk → Embed → Graph
 *
 * Runs after file upload to build a rich understanding of the codebase.
 * Also provides RAG context builder for downstream pipeline operations.
 */

import { prisma } from "./prisma.js";
import { logger } from "./logger.js";
import { downloadBuffer } from "./storage.js";
import { emitProjectStatus } from "./socket.js";
import type { Server as SocketIOServer } from "socket.io";
import { parseFile, type ParseResult } from "./parser.js";
import { chunkFile } from "./chunker.js";
import {
  initVectorStore,
  isEmbeddingEnabled,
  generateEmbeddings,
  storeEmbeddings,
  searchSimilarChunks,
  generateQueryEmbedding,
} from "./embeddings.js";
import { buildRelationshipGraph, getFileContext, type FileContext } from "./knowledge-graph.js";

// ========================== Types ==========================

export interface RAGContext {
  /** Parsed entities in this file */
  entities: Array<{ name: string; type: string; signature: string | null }>;
  /** Files this file depends on (imports) */
  dependencies: Array<{ path: string; signatures: string[] }>;
  /** Files that depend on this file */
  dependents: Array<{ path: string; signatures: string[] }>;
  /** Class hierarchy info */
  classHierarchy: Array<{ className: string; extends: string | null; implements: string[] }>;
  /** Similar code chunks from vector search */
  similarChunks: Array<{ filePath: string; content: string; similarity: number }>;
}

// ========================== Project Indexing ==========================

/**
 * Index an entire project: parse all files, create chunks, generate embeddings, build graph.
 * Called after upload, before the analysis pipeline.
 */
export async function indexProject(projectId: string, io: SocketIOServer): Promise<void> {
  const startTime = Date.now();
  logger.info("Code intelligence indexing started", { projectId });

  try {
  emitProjectStatus(io, projectId, {
    status: "PARSING",
    progress: 5,
    message: "Parsing source code structure...",
  });

  // 1. Get all files for this project
  const files = await prisma.file.findMany({
    where: { projectId },
    select: { id: true, path: true, filename: true, language: true, loc: true, sourceStorageKey: true },
  });

  if (files.length === 0) {
    logger.warn("No files to index", { projectId });
    return;
  }

  // Clean up previous indexing data
  await Promise.all([
    prisma.codeEntity.deleteMany({ where: { projectId } }),
    prisma.codeChunk.deleteMany({ where: { projectId } }),
    prisma.codeRelationship.deleteMany({ where: { projectId } }),
  ]);

  // 2. Parse all files
  const parseResults = new Map<string, ParseResult>();
  const fileContents = new Map<string, string>();
  let totalEntities = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file.sourceStorageKey) continue;

    try {
      const buf = await downloadBuffer(file.sourceStorageKey);
      const content = buf.toString("utf-8");
      fileContents.set(file.path, content);

      const result = parseFile(content, file.language, file.path);
      parseResults.set(file.path, result);

      // Store entities in DB
      if (result.entities.length > 0) {
        await prisma.codeEntity.createMany({
          data: result.entities.map(e => ({
            fileId: file.id,
            projectId,
            name: e.name,
            type: e.type,
            language: file.language,
            startLine: e.startLine,
            endLine: e.endLine,
            signature: e.signature,
            parentName: e.parentName,
            metadata: (e.metadata || {}) as any,
          })),
          skipDuplicates: true,
        });
        totalEntities += result.entities.length;
      }
    } catch (err) {
      logger.warn("Parse failed for file", { path: file.path, error: (err as Error).message });
    }

    // Progress update every 10 files
    if ((i + 1) % 10 === 0 || i === files.length - 1) {
      const pct = Math.round(5 + (20 * (i + 1) / files.length));
      emitProjectStatus(io, projectId, {
        status: "PARSING",
        progress: pct,
        message: `Parsed ${i + 1}/${files.length} files (${totalEntities} entities found)`,
      });
    }
  }

  logger.info("Parsing complete", { projectId, files: files.length, entities: totalEntities });

  // 3. Create semantic chunks
  emitProjectStatus(io, projectId, {
    status: "PARSING",
    progress: 28,
    message: "Creating semantic code chunks...",
  });

  let totalChunks = 0;
  const chunkRecords: Array<{ id: string; fileId: string; content: string }> = [];

  for (const file of files) {
    const content = fileContents.get(file.path);
    const parseResult = parseResults.get(file.path);
    if (!content || !parseResult) continue;

    const chunks = chunkFile(content, parseResult.entities, file.path);

    for (const chunk of chunks) {
      const record = await prisma.codeChunk.create({
        data: {
          fileId: file.id,
          projectId,
          content: chunk.content,
          chunkType: chunk.chunkType,
          startLine: chunk.startLine,
          endLine: chunk.endLine,
          tokenCount: chunk.tokenCount,
          summary: chunk.entityName || null,
        },
      });
      chunkRecords.push({ id: record.id, fileId: file.id, content: chunk.content });
      totalChunks++;
    }
  }

  logger.info("Chunking complete", { projectId, chunks: totalChunks });

  // 4. Generate embeddings (if configured)
  if (isEmbeddingEnabled() && chunkRecords.length > 0) {
    emitProjectStatus(io, projectId, {
      status: "PARSING",
      progress: 40,
      message: `Generating embeddings for ${chunkRecords.length} chunks...`,
    });

    const vectorReady = await initVectorStore();
    if (vectorReady) {
      // Process in batches of 20
      const batchSize = 20;
      let embeddedCount = 0;

      for (let i = 0; i < chunkRecords.length; i += batchSize) {
        const batch = chunkRecords.slice(i, i + batchSize);
        const texts = batch.map(c => c.content);

        try {
          const embeddings = await generateEmbeddings(texts);

          const toStore = embeddings.map(e => ({
            chunkId: batch[e.index - i]?.id || batch[e.index % batchSize]?.id,
            embedding: e.embedding,
          })).filter(e => e.chunkId);

          const stored = await storeEmbeddings(toStore);
          embeddedCount += stored;
        } catch (err) {
          logger.warn("Embedding batch failed", { batch: i, error: (err as Error).message });
        }

        const pct = Math.round(40 + (25 * (i + batchSize) / chunkRecords.length));
        emitProjectStatus(io, projectId, {
          status: "PARSING",
          progress: Math.min(pct, 65),
          message: `Embedded ${Math.min(i + batchSize, chunkRecords.length)}/${chunkRecords.length} chunks`,
        });
      }

      logger.info("Embedding complete", { projectId, embedded: embeddedCount, total: chunkRecords.length });
    }
  } else {
    logger.info("Embedding skipped — no embedding model configured", { projectId });
  }

  // 5. Build relationship graph
  emitProjectStatus(io, projectId, {
    status: "PARSING",
    progress: 70,
    message: "Building code relationship graph...",
  });

  const relCount = await buildRelationshipGraph(projectId, parseResults);

  // 6. Update project with indexing stats
  const elapsed = Date.now() - startTime;

  // Update file records with entity/function counts (keep status as PARSED so pipeline can find them)
  for (const file of files) {
    const parseResult = parseResults.get(file.path);
    if (!parseResult) continue;

    const funcCount = parseResult.entities.filter(e => e.type === "FUNCTION" || e.type === "METHOD").length;
    const complexity = parseResult.entities.filter(e => e.type === "CLASS" || e.type === "INTERFACE").length;

    await prisma.file.update({
      where: { id: file.id },
      data: {
        functionCount: funcCount,
        complexity: complexity,
      },
    });
  }

  emitProjectStatus(io, projectId, {
    status: "PARSING",
    progress: 80,
    message: `Indexing complete: ${totalEntities} entities, ${totalChunks} chunks, ${relCount} relationships`,
  });

  logger.info("Code intelligence indexing complete", {
    projectId,
    files: files.length,
    entities: totalEntities,
    chunks: totalChunks,
    relationships: relCount,
    embeddingsEnabled: isEmbeddingEnabled(),
    elapsedMs: elapsed,
  });

  } catch (err) {
    logger.error("Code intelligence indexing failed", {
      projectId,
      error: (err as Error).message,
      stack: (err as Error).stack,
    });
    // Don't fail the whole pipeline — analysis can still proceed without code intelligence
    emitProjectStatus(io, projectId, {
      status: "PARSING",
      progress: 80,
      message: "Code indexing had errors but continuing to analysis...",
    });
  }
}

// ========================== RAG Context Builder ==========================

/**
 * Build enriched RAG context for a specific file.
 * Uses parsed entities, knowledge graph, and vector search.
 */
export async function buildRAGContext(
  fileId: string,
  projectId: string,
  fileContent?: string,
): Promise<RAGContext> {
  // 1. Get file entities
  const entities = await prisma.codeEntity.findMany({
    where: { fileId },
    select: { name: true, type: true, signature: true },
  });

  // 2. Get file context from graph
  let fileContext: FileContext;
  try {
    fileContext = await getFileContext(fileId, projectId);
  } catch {
    fileContext = { dependencies: [], dependents: [], classHierarchy: [] };
  }

  // 3. Vector search for similar chunks (if content provided and embeddings available)
  let similarChunks: Array<{ filePath: string; content: string; similarity: number }> = [];

  if (fileContent && isEmbeddingEnabled()) {
    try {
      // Use first ~4000 chars of file as query
      const queryText = fileContent.slice(0, 4000);
      const embedding = await generateQueryEmbedding(queryText);

      if (embedding) {
        const results = await searchSimilarChunks(projectId, embedding, 5, 0.6);

        // Fetch file paths for results
        if (results.length > 0) {
          const fileIds = [...new Set(results.map(r => r.fileId))];
          const filesInfo = await prisma.file.findMany({
            where: { id: { in: fileIds } },
            select: { id: true, path: true },
          });
          const pathMap = new Map<string, string>();
          for (const f of filesInfo) pathMap.set(f.id, f.path);

          similarChunks = results
            .filter(r => r.fileId !== fileId) // Exclude self
            .map(r => ({
              filePath: pathMap.get(r.fileId) || "unknown",
              content: r.content,
              similarity: r.similarity,
            }));
        }
      }
    } catch (err) {
      logger.debug("Vector search failed in RAG context", { error: (err as Error).message });
    }
  }

  return {
    entities: entities.map(e => ({ name: e.name, type: e.type, signature: e.signature })),
    dependencies: fileContext.dependencies.map(d => ({
      path: d.file.path,
      signatures: d.entities,
    })),
    dependents: fileContext.dependents.map(d => ({
      path: d.file.path,
      signatures: d.entities,
    })),
    classHierarchy: fileContext.classHierarchy,
    similarChunks,
  };
}

/**
 * Format RAG context into a string for LLM prompts.
 */
export function formatRAGContext(ctx: RAGContext, maxChars = 20000): string {
  const parts: string[] = [];

  // File structure summary
  if (ctx.entities.length > 0) {
    parts.push("=== FILE STRUCTURE ===");
    const byType = new Map<string, string[]>();
    for (const e of ctx.entities) {
      const list = byType.get(e.type) || [];
      list.push(e.signature || e.name);
      byType.set(e.type, list);
    }
    for (const [type, items] of byType) {
      parts.push(`${type}s: ${items.join(", ")}`);
    }
    parts.push("");
  }

  // Dependencies
  if (ctx.dependencies.length > 0) {
    parts.push("=== DEPENDENCIES (files this file imports) ===");
    for (const dep of ctx.dependencies) {
      parts.push(`--- ${dep.path} ---`);
      if (dep.signatures.length > 0) {
        parts.push(dep.signatures.slice(0, 10).join("\n"));
      }
    }
    parts.push("");
  }

  // Dependents
  if (ctx.dependents.length > 0) {
    parts.push("=== DEPENDENTS (files that import this file) ===");
    for (const dep of ctx.dependents.slice(0, 5)) {
      parts.push(`--- ${dep.path} ---`);
      if (dep.signatures.length > 0) {
        parts.push(dep.signatures.slice(0, 5).join("\n"));
      }
    }
    parts.push("");
  }

  // Class hierarchy
  if (ctx.classHierarchy.length > 0) {
    parts.push("=== CLASS HIERARCHY ===");
    for (const ch of ctx.classHierarchy) {
      let line = ch.className;
      if (ch.extends) line += ` extends ${ch.extends}`;
      if (ch.implements.length > 0) line += ` implements ${ch.implements.join(", ")}`;
      parts.push(line);
    }
    parts.push("");
  }

  // Similar code chunks
  if (ctx.similarChunks.length > 0) {
    parts.push("=== SIMILAR CODE (from other project files) ===");
    for (const chunk of ctx.similarChunks.slice(0, 3)) {
      parts.push(`--- ${chunk.filePath} (similarity: ${chunk.similarity.toFixed(2)}) ---`);
      parts.push(chunk.content.slice(0, 3000));
      parts.push("");
    }
  }

  let result = parts.join("\n");
  if (result.length > maxChars) {
    result = result.slice(0, maxChars) + "\n... (context truncated)";
  }

  return result;
}

/**
 * Check if a project has been indexed (has code entities).
 */
export async function isProjectIndexed(projectId: string): Promise<boolean> {
  const count = await prisma.codeEntity.count({ where: { projectId } });
  return count > 0;
}
