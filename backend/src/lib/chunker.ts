/**
 * Semantic Chunker — Splits source code into meaningful chunks at function/class boundaries.
 *
 * Uses parsed entities to determine chunk boundaries. Each chunk is a logical unit:
 * - Module header (imports + constants)
 * - Class (if small enough) or individual methods
 * - Standalone functions
 * - Remaining code blocks
 */

import type { ParsedEntity } from "./parser.js";

// ========================== Types ==========================

export interface SemanticChunk {
  content: string;
  chunkType: "MODULE_HEADER" | "CLASS" | "FUNCTION" | "METHOD" | "BLOCK";
  startLine: number;
  endLine: number;
  entityId?: string;     // Links to ParsedEntity if applicable
  entityName?: string;
  parentName?: string;
  tokenCount: number;
}

// ========================== Config ==========================

const MAX_CHUNK_LINES = 500;     // Split chunks larger than this
const MIN_CHUNK_LINES = 4;       // Merge chunks smaller than this
const CONTEXT_LINES = 5;         // Lines of context to prepend to method chunks

// ========================== Chunker ==========================

export function chunkFile(
  content: string,
  entities: ParsedEntity[],
  filePath: string,
): SemanticChunk[] {
  const lines = content.split("\n");
  const chunks: SemanticChunk[] = [];

  if (lines.length === 0) return chunks;

  // Sort entities by start line
  const sorted = [...entities]
    .filter(e => !["IMPORT", "EXPORT", "PACKAGE", "NAMESPACE", "CONSTANT", "VARIABLE"].includes(e.type))
    .sort((a, b) => a.startLine - b.startLine);

  // 1) Module header: everything before the first class/function entity
  const firstEntityLine = sorted.length > 0 ? sorted[0].startLine : lines.length;
  if (firstEntityLine > 0) {
    const headerContent = lines.slice(0, firstEntityLine).join("\n").trimEnd();
    if (headerContent.trim().length > 0) {
      chunks.push({
        content: headerContent,
        chunkType: "MODULE_HEADER",
        startLine: 0,
        endLine: firstEntityLine - 1,
        tokenCount: estimateTokens(headerContent),
      });
    }
  }

  // 2) Process entities
  const coveredLines = new Set<number>();

  for (const entity of sorted) {
    // Skip if already covered by a parent entity chunk
    if (coveredLines.has(entity.startLine)) continue;

    const entityLines = lines.slice(entity.startLine, entity.endLine + 1);
    const entityContent = entityLines.join("\n");
    const lineCount = entity.endLine - entity.startLine + 1;

    if (entity.type === "CLASS" || entity.type === "INTERFACE" || entity.type === "ENUM" || entity.type === "STRUCT") {
      if (lineCount <= MAX_CHUNK_LINES) {
        // Small class → one chunk
        chunks.push({
          content: entityContent,
          chunkType: "CLASS",
          startLine: entity.startLine,
          endLine: entity.endLine,
          entityName: entity.name,
          tokenCount: estimateTokens(entityContent),
        });
        // Mark all lines as covered
        for (let l = entity.startLine; l <= entity.endLine; l++) coveredLines.add(l);
      } else {
        // Large class → chunk by methods
        const methods = sorted.filter(
          e => e.parentName === entity.name &&
               (e.type === "METHOD" || e.type === "FUNCTION") &&
               e.startLine >= entity.startLine &&
               e.endLine <= entity.endLine
        );

        if (methods.length > 0) {
          // Class header: from class start to first method
          const classHeaderEnd = methods[0].startLine - 1;
          if (classHeaderEnd >= entity.startLine) {
            const headerContent = lines.slice(entity.startLine, classHeaderEnd + 1).join("\n");
            chunks.push({
              content: headerContent,
              chunkType: "CLASS",
              startLine: entity.startLine,
              endLine: classHeaderEnd,
              entityName: entity.name + " (header)",
              tokenCount: estimateTokens(headerContent),
            });
          }

          // Each method as a chunk (with class context prepended)
          const classContext = buildClassContext(lines, entity);
          for (const method of methods) {
            const methodLines = lines.slice(method.startLine, method.endLine + 1);
            const methodContent = classContext + "\n\n" + methodLines.join("\n");
            chunks.push({
              content: methodContent,
              chunkType: "METHOD",
              startLine: method.startLine,
              endLine: method.endLine,
              entityName: method.name,
              parentName: entity.name,
              tokenCount: estimateTokens(methodContent),
            });
            for (let l = method.startLine; l <= method.endLine; l++) coveredLines.add(l);
          }
        }

        for (let l = entity.startLine; l <= entity.endLine; l++) coveredLines.add(l);
      }
    } else if (entity.type === "FUNCTION" || entity.type === "METHOD") {
      // Standalone function (not inside a class that was already chunked)
      if (!entity.parentName || !sorted.some(e =>
        (e.type === "CLASS" || e.type === "INTERFACE") &&
        e.name === entity.parentName &&
        e.startLine < entity.startLine
      )) {
        // Add a few lines of context before the function
        const contextStart = Math.max(0, entity.startLine - CONTEXT_LINES);
        const prefix = entity.startLine > contextStart
          ? lines.slice(contextStart, entity.startLine).join("\n") + "\n"
          : "";
        const funcContent = prefix + entityContent;

        chunks.push({
          content: funcContent,
          chunkType: entity.parentName ? "METHOD" : "FUNCTION",
          startLine: contextStart,
          endLine: entity.endLine,
          entityName: entity.name,
          parentName: entity.parentName || undefined,
          tokenCount: estimateTokens(funcContent),
        });
        for (let l = entity.startLine; l <= entity.endLine; l++) coveredLines.add(l);
      }
    }
  }

  // 3) Collect uncovered regions as BLOCK chunks
  let blockStart: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    if (!coveredLines.has(i) && lines[i].trim().length > 0) {
      if (blockStart === null) blockStart = i;
    } else if (blockStart !== null) {
      const blockContent = lines.slice(blockStart, i).join("\n").trimEnd();
      if (blockContent.trim().length > 0 && (i - blockStart) >= MIN_CHUNK_LINES) {
        chunks.push({
          content: blockContent,
          chunkType: "BLOCK",
          startLine: blockStart,
          endLine: i - 1,
          tokenCount: estimateTokens(blockContent),
        });
      }
      blockStart = null;
    }
  }
  // Flush trailing block
  if (blockStart !== null) {
    const blockContent = lines.slice(blockStart).join("\n").trimEnd();
    if (blockContent.trim().length > 0 && (lines.length - blockStart) >= MIN_CHUNK_LINES) {
      chunks.push({
        content: blockContent,
        chunkType: "BLOCK",
        startLine: blockStart,
        endLine: lines.length - 1,
        tokenCount: estimateTokens(blockContent),
      });
    }
  }

  // 4) Split any oversized chunks
  const finalChunks: SemanticChunk[] = [];
  for (const chunk of chunks) {
    if (chunk.tokenCount > 6000) {
      finalChunks.push(...splitLargeChunk(chunk));
    } else {
      finalChunks.push(chunk);
    }
  }

  // 5) Merge tiny adjacent chunks
  return mergeSmallChunks(finalChunks);
}

// ========================== Helpers ==========================

/** Build a compact class context string (class declaration + field signatures) */
function buildClassContext(lines: string[], classEntity: ParsedEntity): string {
  const contextLines: string[] = [];
  // Class declaration line
  contextLines.push(lines[classEntity.startLine]);
  // First few lines (fields, constants) up to CONTEXT_LINES
  for (let i = classEntity.startLine + 1; i <= Math.min(classEntity.startLine + CONTEXT_LINES, classEntity.endLine); i++) {
    contextLines.push(lines[i]);
  }
  if (classEntity.endLine > classEntity.startLine + CONTEXT_LINES) {
    contextLines.push("  // ...");
  }
  return contextLines.join("\n");
}

/** Estimate token count (~4 chars per token) */
function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

/** Split a large chunk into smaller pieces at line boundaries */
function splitLargeChunk(chunk: SemanticChunk): SemanticChunk[] {
  const lines = chunk.content.split("\n");
  const maxLines = MAX_CHUNK_LINES;
  const result: SemanticChunk[] = [];
  let start = 0;

  while (start < lines.length) {
    const end = Math.min(start + maxLines, lines.length);
    const content = lines.slice(start, end).join("\n");
    result.push({
      content,
      chunkType: chunk.chunkType,
      startLine: chunk.startLine + start,
      endLine: chunk.startLine + end - 1,
      entityName: chunk.entityName ? `${chunk.entityName} (part ${result.length + 1})` : undefined,
      parentName: chunk.parentName,
      tokenCount: estimateTokens(content),
    });
    start = end;
  }

  return result;
}

/** Merge adjacent small chunks that are below MIN_CHUNK_LINES */
function mergeSmallChunks(chunks: SemanticChunk[]): SemanticChunk[] {
  if (chunks.length <= 1) return chunks;

  const result: SemanticChunk[] = [];
  let pending: SemanticChunk | null = null;

  for (const chunk of chunks) {
    if (pending) {
      const pendingLines = pending.content.split("\n").length;
      const chunkLines = chunk.content.split("\n").length;

      if (pendingLines < MIN_CHUNK_LINES && chunkLines < MIN_CHUNK_LINES) {
        // Merge
        const mergedContent: string = pending.content + "\n\n" + chunk.content;
        pending = {
          content: mergedContent,
          chunkType: "BLOCK",
          startLine: pending.startLine,
          endLine: chunk.endLine,
          tokenCount: estimateTokens(mergedContent),
        };
        continue;
      } else {
        if (pendingLines >= MIN_CHUNK_LINES) {
          result.push(pending);
        }
        pending = chunk;
        continue;
      }
    }
    pending = chunk;
  }

  if (pending && pending.content.split("\n").length >= MIN_CHUNK_LINES) {
    result.push(pending);
  } else if (pending && result.length > 0) {
    // Merge last tiny chunk into previous
    const last = result[result.length - 1];
    const merged = last.content + "\n\n" + pending.content;
    result[result.length - 1] = { ...last, content: merged, endLine: pending.endLine, tokenCount: estimateTokens(merged) };
  } else if (pending) {
    result.push(pending);
  }

  return result;
}
