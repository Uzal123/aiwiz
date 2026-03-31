/**
 * Knowledge Graph — Builds and queries the code relationship graph.
 *
 * Resolves cross-file references (imports → actual files), tracks class hierarchies,
 * and enables dependency-aware context retrieval for RAG.
 */

import { prisma } from "./prisma.js";
import { logger } from "./logger.js";
import type { ParsedRelationship, ParseResult } from "./parser.js";
import { extractCallTargets } from "./parser.js";

// ========================== Types ==========================

interface FileInfo {
  id: string;
  path: string;
  filename: string;
  language: string | null;
}

interface RelatedFile {
  file: FileInfo;
  relationship: string;
  entities: string[];   // Entity names/signatures from that file
}

export interface FileContext {
  dependencies: RelatedFile[];   // Files this file imports/uses
  dependents: RelatedFile[];     // Files that import/use this file
  classHierarchy: Array<{ className: string; extends: string | null; implements: string[] }>;
}

// ========================== Graph Building ==========================

/**
 * Build the full relationship graph for a project.
 * Resolves import targets to actual files and creates CodeRelationship records.
 */
export async function buildRelationshipGraph(
  projectId: string,
  parseResults: Map<string, ParseResult>,
): Promise<number> {
  // Get all files in the project
  const projectFiles = await prisma.file.findMany({
    where: { projectId },
    select: { id: true, path: true, filename: true, language: true },
  });

  const fileMap = new Map<string, FileInfo>();
  for (const f of projectFiles) {
    fileMap.set(f.path, f);
  }

  // Clear existing relationships for this project
  await prisma.codeRelationship.deleteMany({ where: { projectId } });

  const relationships: Array<{
    projectId: string;
    sourceFileId: string;
    targetFileId: string | null;
    sourceEntity: string;
    targetEntity: string;
    type: string;
    metadata?: unknown;
  }> = [];

  for (const [filePath, parseResult] of parseResults) {
    const sourceFile = fileMap.get(filePath);
    if (!sourceFile) continue;

    for (const rel of parseResult.relationships) {
      if (rel.type === "IMPORTS") {
        // Resolve import target to an actual file
        const targetFile = resolveImportTarget(rel.targetEntity, filePath, projectFiles);
        relationships.push({
          projectId,
          sourceFileId: sourceFile.id,
          targetFileId: targetFile?.id || null,
          sourceEntity: rel.sourceEntity,
          targetEntity: rel.targetEntity,
          type: "IMPORTS",
        });
      } else if (rel.type === "EXTENDS" || rel.type === "IMPLEMENTS") {
        // Find the file that contains the target class/interface
        const targetFile = findFileForEntity(rel.targetEntity, parseResults, fileMap);
        relationships.push({
          projectId,
          sourceFileId: sourceFile.id,
          targetFileId: targetFile?.id || null,
          sourceEntity: rel.sourceEntity,
          targetEntity: rel.targetEntity,
          type: rel.type,
        });
      } else if (rel.type === "CONTAINS") {
        relationships.push({
          projectId,
          sourceFileId: sourceFile.id,
          targetFileId: sourceFile.id,
          sourceEntity: rel.sourceEntity,
          targetEntity: rel.targetEntity,
          type: "CONTAINS",
        });
      } else if (rel.type === "CALLS") {
        const targetFile = findFileForEntity(rel.targetEntity, parseResults, fileMap);
        relationships.push({
          projectId,
          sourceFileId: sourceFile.id,
          targetFileId: targetFile?.id || null,
          sourceEntity: rel.sourceEntity,
          targetEntity: rel.targetEntity,
          type: "CALLS",
        });
      }
    }

    // Extract function call targets and try to match to known entities
    const content = parseResult.entities.length > 0
      ? "" // Skip call extraction if we already have CALLS relationships from parser
      : "";

    // Build CALLS relationships from function call heuristics
    const allEntityNames = new Map<string, string>(); // entityName → fileId
    for (const [fp, pr] of parseResults) {
      const fInfo = fileMap.get(fp);
      if (!fInfo || fInfo.id === sourceFile.id) continue;
      for (const entity of pr.entities) {
        if (entity.type === "FUNCTION" || entity.type === "METHOD" || entity.type === "CLASS") {
          allEntityNames.set(entity.name, fInfo.id);
        }
      }
    }
  }

  // Batch insert all relationships
  if (relationships.length > 0) {
    await prisma.codeRelationship.createMany({
      data: relationships.map(r => ({
        projectId: r.projectId,
        sourceFileId: r.sourceFileId,
        targetFileId: r.targetFileId,
        sourceEntity: r.sourceEntity,
        targetEntity: r.targetEntity,
        type: r.type,
      })),
      skipDuplicates: true,
    });
  }

  logger.info("Relationship graph built", { projectId, relationships: relationships.length });
  return relationships.length;
}

// ========================== Import Resolution ==========================

/**
 * Resolve an import target string to an actual project file.
 * Handles different import styles across languages.
 */
function resolveImportTarget(
  importTarget: string,
  sourceFilePath: string,
  projectFiles: FileInfo[],
): FileInfo | null {
  // Clean up the import target
  const target = importTarget
    .replace(/;$/, "")
    .replace(/['"]/g, "")
    .trim();

  // Skip standard library / system imports
  if (isSystemImport(target)) return null;

  // Strategy 1: Direct path match (JS/TS relative imports)
  if (target.startsWith("./") || target.startsWith("../")) {
    const sourceDir = sourceFilePath.substring(0, sourceFilePath.lastIndexOf("/") + 1);
    const resolved = normalizePath(sourceDir + target);
    const variations = [resolved, resolved + ".ts", resolved + ".js", resolved + ".tsx", resolved + ".jsx", resolved + "/index.ts", resolved + "/index.js"];
    for (const v of variations) {
      const found = projectFiles.find(f => f.path === v || f.path.endsWith("/" + v));
      if (found) return found;
    }
  }

  // Strategy 2: Class name match (Java: com.app.service.AccountService → AccountService.java)
  const lastPart = target.split(/[./\\]/).pop() || target;
  const classFile = projectFiles.find(f =>
    f.filename === lastPart + ".java" ||
    f.filename === lastPart + ".kt" ||
    f.filename === lastPart + ".cs" ||
    f.filename === lastPart + ".py" ||
    f.filename === lastPart + ".ts" ||
    f.filename === lastPart + ".js"
  );
  if (classFile) return classFile;

  // Strategy 3: Module path match (Python: app.models → app/models.py)
  const modulePath = target.replace(/\./g, "/");
  const moduleVariations = [modulePath + ".py", modulePath + "/__init__.py", modulePath + ".ts", modulePath + ".js"];
  for (const v of moduleVariations) {
    const found = projectFiles.find(f => f.path.endsWith(v));
    if (found) return found;
  }

  // Strategy 4: Header file match (C/C++)
  const headerFile = projectFiles.find(f => f.filename === target || f.path.endsWith("/" + target));
  if (headerFile) return headerFile;

  // Strategy 5: Fuzzy filename match
  const fuzzyTarget = lastPart.toLowerCase();
  const fuzzy = projectFiles.find(f =>
    f.filename.toLowerCase().replace(/\.[^.]+$/, "") === fuzzyTarget
  );
  if (fuzzy) return fuzzy;

  return null;
}

/**
 * Check if an import target is a system/standard library import.
 */
function isSystemImport(target: string): boolean {
  // Java standard library
  if (target.startsWith("java.") || target.startsWith("javax.") || target.startsWith("org.w3c.") || target.startsWith("sun.")) return true;
  // Python standard library (common ones)
  if (["os", "sys", "re", "json", "math", "datetime", "collections", "functools", "itertools", "typing", "pathlib", "io", "string", "time", "logging", "abc", "enum", "dataclasses", "contextlib", "asyncio", "unittest", "copy", "hashlib", "base64", "urllib", "http", "socket", "threading", "multiprocessing", "subprocess"].includes(target.split(".")[0])) return true;
  // C# System namespace
  if (target.startsWith("System.") || target === "System") return true;
  // Go standard library
  if (["fmt", "os", "io", "net", "math", "time", "strings", "strconv", "sync", "context", "errors", "log", "encoding", "crypto", "database", "html", "image", "regexp", "sort", "testing", "unicode", "bytes", "bufio", "path", "reflect", "runtime"].includes(target.split("/")[0])) return true;
  // Node.js built-ins
  if (["fs", "path", "http", "https", "url", "util", "os", "stream", "events", "crypto", "child_process", "buffer", "net", "dns", "cluster", "tls", "zlib", "readline", "querystring", "assert", "process", "node:"].some(b => target === b || target.startsWith(b + "/") || target.startsWith("node:"))) return true;
  // C/C++ standard headers
  if (target.startsWith("std") || ["stdio.h", "stdlib.h", "string.h", "math.h", "time.h", "assert.h", "errno.h", "signal.h", "ctype.h", "limits.h", "float.h"].includes(target)) return true;

  return false;
}

/**
 * Normalize a file path (resolve .. and .)
 */
function normalizePath(p: string): string {
  const parts = p.split("/");
  const result: string[] = [];
  for (const part of parts) {
    if (part === "..") result.pop();
    else if (part !== ".") result.push(part);
  }
  return result.join("/");
}

/**
 * Find the file that defines a given entity (class, function, etc.)
 */
function findFileForEntity(
  entityName: string,
  parseResults: Map<string, ParseResult>,
  fileMap: Map<string, FileInfo>,
): FileInfo | null {
  for (const [filePath, result] of parseResults) {
    const match = result.entities.find(e =>
      e.name === entityName &&
      (e.type === "CLASS" || e.type === "INTERFACE" || e.type === "ENUM" || e.type === "STRUCT" || e.type === "FUNCTION")
    );
    if (match) return fileMap.get(filePath) || null;
  }
  return null;
}

// ========================== Graph Querying ==========================

/**
 * Get the full context for a file: dependencies, dependents, and class hierarchy.
 */
export async function getFileContext(fileId: string, projectId: string): Promise<FileContext> {
  // Get relationships where this file is source (dependencies)
  const outgoing = await prisma.codeRelationship.findMany({
    where: { sourceFileId: fileId, projectId, type: { not: "CONTAINS" } },
  });

  // Get relationships where this file is target (dependents)
  const incoming = await prisma.codeRelationship.findMany({
    where: { targetFileId: fileId, projectId, type: { not: "CONTAINS" } },
  });

  // Collect unique file IDs
  const relatedFileIds = new Set<string>();
  for (const r of outgoing) { if (r.targetFileId) relatedFileIds.add(r.targetFileId); }
  for (const r of incoming) { relatedFileIds.add(r.sourceFileId); }
  relatedFileIds.delete(fileId); // Remove self

  // Fetch file info
  const relatedFiles = relatedFileIds.size > 0
    ? await prisma.file.findMany({
        where: { id: { in: Array.from(relatedFileIds) } },
        select: { id: true, path: true, filename: true, language: true },
      })
    : [];

  const fileById = new Map<string, FileInfo>();
  for (const f of relatedFiles) fileById.set(f.id, f);

  // Fetch entity signatures for related files
  const entityMap = new Map<string, string[]>(); // fileId → entity signatures
  if (relatedFileIds.size > 0) {
    const entities = await prisma.codeEntity.findMany({
      where: {
        fileId: { in: Array.from(relatedFileIds) },
        type: { in: ["CLASS", "INTERFACE", "FUNCTION", "METHOD", "STRUCT", "ENUM"] },
      },
      select: { fileId: true, signature: true, name: true, type: true },
    });
    for (const e of entities) {
      const list = entityMap.get(e.fileId) || [];
      list.push(e.signature || `${e.type} ${e.name}`);
      entityMap.set(e.fileId, list);
    }
  }

  // Build dependencies
  const dependencies: RelatedFile[] = [];
  const depFileIds = new Set<string>();
  for (const r of outgoing) {
    if (r.targetFileId && !depFileIds.has(r.targetFileId) && fileById.has(r.targetFileId)) {
      depFileIds.add(r.targetFileId);
      dependencies.push({
        file: fileById.get(r.targetFileId)!,
        relationship: r.type,
        entities: entityMap.get(r.targetFileId) || [],
      });
    }
  }

  // Build dependents
  const dependents: RelatedFile[] = [];
  const depentFileIds = new Set<string>();
  for (const r of incoming) {
    if (!depentFileIds.has(r.sourceFileId) && fileById.has(r.sourceFileId)) {
      depentFileIds.add(r.sourceFileId);
      dependents.push({
        file: fileById.get(r.sourceFileId)!,
        relationship: r.type,
        entities: entityMap.get(r.sourceFileId) || [],
      });
    }
  }

  // Build class hierarchy
  const classRels = await prisma.codeRelationship.findMany({
    where: { sourceFileId: fileId, projectId, type: { in: ["EXTENDS", "IMPLEMENTS"] } },
  });
  const classHierarchyMap = new Map<string, { extends: string | null; implements: string[] }>();
  for (const r of classRels) {
    const entry = classHierarchyMap.get(r.sourceEntity) || { extends: null, implements: [] };
    if (r.type === "EXTENDS") entry.extends = r.targetEntity;
    if (r.type === "IMPLEMENTS") entry.implements.push(r.targetEntity);
    classHierarchyMap.set(r.sourceEntity, entry);
  }

  return {
    dependencies,
    dependents,
    classHierarchy: Array.from(classHierarchyMap.entries()).map(([name, h]) => ({
      className: name, extends: h.extends, implements: h.implements,
    })),
  };
}

/**
 * Get the dependency depth for a file (how many files transitively depend on it).
 * Useful for prioritizing conversion order.
 */
export async function getFileDependencyOrder(projectId: string): Promise<string[]> {
  const files = await prisma.file.findMany({
    where: { projectId },
    select: { id: true, path: true },
  });

  const importRels = await prisma.codeRelationship.findMany({
    where: { projectId, type: "IMPORTS" },
    select: { sourceFileId: true, targetFileId: true },
  });

  // Build adjacency list: file → files it depends on
  const deps = new Map<string, Set<string>>();
  for (const f of files) deps.set(f.id, new Set());
  for (const r of importRels) {
    if (r.targetFileId) {
      const s = deps.get(r.sourceFileId);
      if (s) s.add(r.targetFileId);
    }
  }

  // Topological sort (files with no deps first → leaf files last)
  const visited = new Set<string>();
  const order: string[] = [];

  function visit(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const fileDeps = deps.get(id) || new Set();
    for (const dep of fileDeps) visit(dep);
    order.push(id);
  }

  for (const f of files) visit(f.id);
  return order;
}
