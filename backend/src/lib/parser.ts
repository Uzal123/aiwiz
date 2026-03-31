/**
 * Code Parser — Extracts structural entities and relationships from source code.
 *
 * Uses pattern-based analysis to identify classes, functions, methods, imports,
 * and their relationships. Supports Java, Python, JS/TS, C#, Go, C/C++, COBOL,
 * and a generic fallback for other languages.
 */

import { logger } from "./logger.js";

// ========================== Types ==========================

export type EntityType =
  | "CLASS" | "INTERFACE" | "ENUM" | "STRUCT"
  | "FUNCTION" | "METHOD"
  | "IMPORT" | "EXPORT"
  | "VARIABLE" | "CONSTANT"
  | "TYPE" | "NAMESPACE" | "PACKAGE";

export type RelationshipType =
  | "IMPORTS" | "EXTENDS" | "IMPLEMENTS"
  | "CALLS" | "USES" | "CONTAINS";

export interface ParsedEntity {
  name: string;
  type: EntityType;
  startLine: number;
  endLine: number;
  signature: string | null;
  parentName: string | null;
  metadata: Record<string, unknown>;
}

export interface ParsedRelationship {
  sourceEntity: string;
  targetEntity: string;
  type: RelationshipType;
  metadata?: Record<string, unknown>;
}

export interface ParseResult {
  entities: ParsedEntity[];
  relationships: ParsedRelationship[];
  language: string;
  filePath: string;
}

// ========================== Helpers ==========================

function findBlockEnd(lines: string[], startLine: number, open = "{", close = "}"): number {
  let depth = 0;
  let foundOpen = false;
  for (let i = startLine; i < lines.length; i++) {
    for (const ch of lines[i]) {
      if (ch === open) { depth++; foundOpen = true; }
      if (ch === close) { depth--; }
      if (foundOpen && depth === 0) return i;
    }
  }
  return lines.length - 1;
}

function leadingSpaces(line: string): number {
  const m = line.match(/^(\s*)/);
  return m ? m[1].replace(/\t/g, "    ").length : 0;
}

function findPythonBlockEnd(lines: string[], startLine: number): number {
  const indent = leadingSpaces(lines[startLine]);
  for (let i = startLine + 1; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    if (leadingSpaces(lines[i]) <= indent) return i - 1;
  }
  return lines.length - 1;
}

function lastWord(s: string): string {
  const parts = s.replace(/;/g, "").trim().split(/[\s.]+/);
  return parts[parts.length - 1] || s;
}

// ========================== Main Parser ==========================

export function parseFile(content: string, language: string | null, filePath: string): ParseResult {
  const lang = (language || "").toLowerCase();
  const lines = content.split("\n");
  let result: ParseResult;

  switch (lang) {
    case "java":
    case "kotlin":
      result = parseJava(lines, filePath, language || "Java");
      break;
    case "python":
      result = parsePython(lines, filePath);
      break;
    case "javascript":
    case "typescript":
      result = parseJavaScript(lines, filePath, language || "JavaScript");
      break;
    case "c#":
    case "vb.net":
      result = parseCSharp(lines, filePath, language || "C#");
      break;
    case "go":
      result = parseGo(lines, filePath);
      break;
    case "c":
    case "c++":
      result = parseCpp(lines, filePath, language || "C");
      break;
    case "cobol":
      result = parseCOBOL(lines, filePath);
      break;
    case "php":
      result = parsePHP(lines, filePath);
      break;
    case "ruby":
      result = parseRuby(lines, filePath);
      break;
    default:
      result = parseGeneric(lines, filePath, language || "unknown");
      break;
  }

  addContainsRelationships(result);

  logger.debug("File parsed", {
    filePath,
    language: lang,
    entities: result.entities.length,
    relationships: result.relationships.length,
  });

  return result;
}

// ========================== Java / Kotlin ==========================

function parseJava(lines: string[], filePath: string, language: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Package
    const pkgMatch = trimmed.match(/^package\s+([\w.]+)\s*;?/);
    if (pkgMatch) {
      entities.push({ name: pkgMatch[1], type: "PACKAGE", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      continue;
    }

    // Import
    const impMatch = trimmed.match(/^import\s+(static\s+)?([\w.*]+)\s*;?/);
    if (impMatch) {
      const target = impMatch[2];
      entities.push({ name: target, type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: { static: !!impMatch[1] } });
      relationships.push({ sourceEntity: filePath, targetEntity: target, type: "IMPORTS" });
      continue;
    }

    // Class / Interface / Enum
    const classMatch = trimmed.match(/^(?:public\s+|private\s+|protected\s+)?(?:abstract\s+|final\s+|static\s+|sealed\s+)*(class|interface|enum|record)\s+(\w+)(?:\s*<[^>]*>)?(?:\s+extends\s+(\w+))?(?:\s+implements\s+([\w,\s]+))?/);
    if (classMatch) {
      const endLine = findBlockEnd(lines, i);
      const name = classMatch[2];
      entities.push({
        name,
        type: classMatch[1] === "interface" ? "INTERFACE" : classMatch[1] === "enum" ? "ENUM" : "CLASS",
        startLine: i, endLine,
        signature: trimmed.replace(/\s*\{.*$/, ""),
        parentName: currentClass,
        metadata: {},
      });
      if (classMatch[3]) relationships.push({ sourceEntity: name, targetEntity: classMatch[3], type: "EXTENDS" });
      if (classMatch[4]) {
        classMatch[4].split(",").map(s => s.trim()).filter(Boolean).forEach(iface => {
          relationships.push({ sourceEntity: name, targetEntity: iface, type: "IMPLEMENTS" });
        });
      }
      currentClass = name;
      continue;
    }

    // Annotation — skip
    if (trimmed.startsWith("@")) continue;

    // Method / Constructor
    const methodMatch = trimmed.match(/^(?:public|private|protected)?\s*(?:static\s+)?(?:final\s+)?(?:synchronized\s+)?(?:abstract\s+)?(?:default\s+)?(?:<[\w<>,?\s]+>\s+)?(?:(\w+(?:<[\w<>,?\s]+>)?(?:\[\])?)\s+)?(\w+)\s*\(([^)]*)\)\s*(?:throws\s+[\w,\s]+)?\s*\{?/);
    if (methodMatch && currentClass && !trimmed.startsWith("if") && !trimmed.startsWith("for") && !trimmed.startsWith("while") && !trimmed.startsWith("switch") && !trimmed.startsWith("return") && !trimmed.startsWith("//")) {
      const name = methodMatch[2];
      if (name === currentClass || methodMatch[1]) { // Constructor or method
        const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
        entities.push({
          name,
          type: "METHOD",
          startLine: i, endLine,
          signature: trimmed.replace(/\s*\{.*$/, ""),
          parentName: currentClass,
          metadata: { returnType: methodMatch[1] || "void", params: methodMatch[3] || "" },
        });
      }
    }
  }

  return { entities, relationships, language, filePath };
}

// ========================== Python ==========================

function parsePython(lines: string[], filePath: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;
  let classIndent = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    const indent = leadingSpaces(line);

    // Track class scope
    if (currentClass && indent <= classIndent && trimmed !== "" && !trimmed.startsWith("#") && !trimmed.startsWith("@")) {
      currentClass = null;
      classIndent = -1;
    }

    // Import
    const fromImpMatch = trimmed.match(/^from\s+([\w.]+)\s+import\s+(.+)/);
    if (fromImpMatch) {
      const module = fromImpMatch[1];
      entities.push({ name: module, type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: { names: fromImpMatch[2] } });
      relationships.push({ sourceEntity: filePath, targetEntity: module, type: "IMPORTS" });
      continue;
    }
    const impMatch = trimmed.match(/^import\s+([\w.]+(?:\s+as\s+\w+)?(?:\s*,\s*[\w.]+(?:\s+as\s+\w+)?)*)/);
    if (impMatch) {
      const modules = impMatch[1].split(",").map(s => s.trim().split(/\s+as\s+/)[0]);
      modules.forEach(m => {
        entities.push({ name: m, type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
        relationships.push({ sourceEntity: filePath, targetEntity: m, type: "IMPORTS" });
      });
      continue;
    }

    // Class
    const classMatch = trimmed.match(/^class\s+(\w+)(?:\(([^)]*)\))?\s*:/);
    if (classMatch) {
      const endLine = findPythonBlockEnd(lines, i);
      const name = classMatch[1];
      entities.push({ name, type: "CLASS", startLine: i, endLine, signature: trimmed, parentName: null, metadata: {} });
      if (classMatch[2]) {
        classMatch[2].split(",").map(s => s.trim()).filter(s => s && s !== "object").forEach(base => {
          const baseName = base.split("(")[0].split("[")[0].trim();
          relationships.push({ sourceEntity: name, targetEntity: baseName, type: "EXTENDS" });
        });
      }
      currentClass = name;
      classIndent = indent;
      continue;
    }

    // Function / Method
    const funcMatch = trimmed.match(/^(?:async\s+)?def\s+(\w+)\s*\(([^)]*)\)/);
    if (funcMatch) {
      const endLine = findPythonBlockEnd(lines, i);
      const name = funcMatch[1];
      const isMethod = currentClass && indent > classIndent;
      entities.push({
        name,
        type: isMethod ? "METHOD" : "FUNCTION",
        startLine: i, endLine,
        signature: trimmed.replace(/\s*:.*$/, ""),
        parentName: isMethod ? currentClass : null,
        metadata: { params: funcMatch[2], async: trimmed.startsWith("async") },
      });
      continue;
    }

    // Decorator (mark on next entity)
    if (trimmed.startsWith("@")) continue;

    // Module-level variable/constant
    const varMatch = trimmed.match(/^([A-Z_][A-Z_0-9]*)\s*[=:]/);
    if (varMatch && indent === 0 && !currentClass) {
      entities.push({ name: varMatch[1], type: "CONSTANT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
    }
  }

  return { entities, relationships, language: "Python", filePath };
}

// ========================== JavaScript / TypeScript ==========================

function parseJavaScript(lines: string[], filePath: string, language: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    // Import
    const esImpMatch = trimmed.match(/^import\s+(?:\{[^}]+\}|[\w*]+(?:\s+as\s+\w+)?|\*\s+as\s+\w+)(?:\s*,\s*(?:\{[^}]+\}|[\w*]+))*\s+from\s+['"]([^'"]+)['"]/);
    if (esImpMatch) {
      entities.push({ name: esImpMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: esImpMatch[1], type: "IMPORTS" });
      continue;
    }
    const reqMatch = trimmed.match(/^(?:const|let|var)\s+(?:\{[^}]+\}|\w+)\s*=\s*require\s*\(\s*['"]([^'"]+)['"]\s*\)/);
    if (reqMatch) {
      entities.push({ name: reqMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: reqMatch[1], type: "IMPORTS" });
      continue;
    }

    // Export
    const exportMatch = trimmed.match(/^export\s+(default\s+)?(?:async\s+)?(?:class|function\*?|const|let|var|interface|type|enum)\s+(\w+)/);
    if (exportMatch && !trimmed.match(/^export\s+(default\s+)?(?:class|function)/)) {
      // non-class/function export
    }

    // Class
    const classMatch = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:abstract\s+)?class\s+(\w+)(?:\s+extends\s+(\w+))?(?:\s+implements\s+([\w,\s]+))?/);
    if (classMatch) {
      const endLine = findBlockEnd(lines, i);
      const name = classMatch[1];
      entities.push({ name, type: "CLASS", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: { exported: trimmed.startsWith("export") } });
      if (classMatch[2]) relationships.push({ sourceEntity: name, targetEntity: classMatch[2], type: "EXTENDS" });
      if (classMatch[3]) classMatch[3].split(",").map(s => s.trim()).filter(Boolean).forEach(iface => {
        relationships.push({ sourceEntity: name, targetEntity: iface, type: "IMPLEMENTS" });
      });
      currentClass = name;
      continue;
    }

    // Interface (TypeScript)
    const ifaceMatch = trimmed.match(/^(?:export\s+)?interface\s+(\w+)(?:\s+extends\s+([\w,\s]+))?/);
    if (ifaceMatch) {
      const endLine = findBlockEnd(lines, i);
      entities.push({ name: ifaceMatch[1], type: "INTERFACE", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: {} });
      if (ifaceMatch[2]) ifaceMatch[2].split(",").map(s => s.trim()).filter(Boolean).forEach(base => {
        relationships.push({ sourceEntity: ifaceMatch[1], targetEntity: base, type: "EXTENDS" });
      });
      continue;
    }

    // Type alias (TypeScript)
    const typeMatch = trimmed.match(/^(?:export\s+)?type\s+(\w+)/);
    if (typeMatch) {
      entities.push({ name: typeMatch[1], type: "TYPE", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      continue;
    }

    // Enum (TypeScript)
    const enumMatch = trimmed.match(/^(?:export\s+)?(?:const\s+)?enum\s+(\w+)/);
    if (enumMatch) {
      const endLine = findBlockEnd(lines, i);
      entities.push({ name: enumMatch[1], type: "ENUM", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: {} });
      continue;
    }

    // Function declaration
    const funcMatch = trimmed.match(/^(?:export\s+)?(?:default\s+)?(?:async\s+)?function\s*\*?\s*(\w+)\s*\(([^)]*)\)/);
    if (funcMatch) {
      const endLine = findBlockEnd(lines, i);
      entities.push({ name: funcMatch[1], type: "FUNCTION", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: { params: funcMatch[2], async: trimmed.includes("async") } });
      continue;
    }

    // Arrow function assigned to const
    const arrowMatch = trimmed.match(/^(?:export\s+)?(?:const|let|var)\s+(\w+)\s*(?::\s*[^=]+)?\s*=\s*(?:async\s+)?\(?/);
    if (arrowMatch && (trimmed.includes("=>") || (i + 1 < lines.length && lines[i + 1].trim().includes("=>")))) {
      const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
      entities.push({ name: arrowMatch[1], type: "FUNCTION", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, "").replace(/\s*=>.*$/, ""), parentName: null, metadata: {} });
      continue;
    }

    // Class method
    if (currentClass) {
      const methodMatch = trimmed.match(/^(?:static\s+)?(?:async\s+)?(?:get\s+|set\s+)?(\w+)\s*\(([^)]*)\)\s*(?::\s*\w+)?\s*\{/);
      if (methodMatch && !["if", "for", "while", "switch", "catch"].includes(methodMatch[1])) {
        const endLine = findBlockEnd(lines, i);
        entities.push({ name: methodMatch[1], type: "METHOD", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: currentClass, metadata: { params: methodMatch[2] } });
      }
    }
  }

  return { entities, relationships, language, filePath };
}

// ========================== C# ==========================

function parseCSharp(lines: string[], filePath: string, language: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Using
    const usingMatch = trimmed.match(/^using\s+([\w.]+)\s*;/);
    if (usingMatch) {
      entities.push({ name: usingMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: usingMatch[1], type: "IMPORTS" });
      continue;
    }

    // Namespace
    const nsMatch = trimmed.match(/^namespace\s+([\w.]+)/);
    if (nsMatch) {
      entities.push({ name: nsMatch[1], type: "NAMESPACE", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      continue;
    }

    // Class / Struct / Interface / Enum / Record
    const classMatch = trimmed.match(/^(?:public|private|protected|internal)?\s*(?:abstract|sealed|static|partial|readonly)?\s*(?:abstract|sealed|static|partial|readonly)?\s*(class|struct|interface|enum|record)\s+(\w+)(?:<[^>]*>)?(?:\s*:\s*(.+?))?(?:\s*where\s|$|\s*\{)/);
    if (classMatch) {
      const endLine = findBlockEnd(lines, i);
      const name = classMatch[2];
      const kind = classMatch[1];
      entities.push({
        name,
        type: kind === "interface" ? "INTERFACE" : kind === "enum" ? "ENUM" : kind === "struct" ? "STRUCT" : "CLASS",
        startLine: i, endLine,
        signature: trimmed.replace(/\s*\{.*$/, ""),
        parentName: currentClass,
        metadata: {},
      });
      if (classMatch[3]) {
        const bases = classMatch[3].split(",").map(s => s.trim().split("<")[0]);
        bases.forEach((base, idx) => {
          if (base.startsWith("I") && base.length > 1 && base[1] === base[1].toUpperCase()) {
            relationships.push({ sourceEntity: name, targetEntity: base, type: "IMPLEMENTS" });
          } else if (idx === 0) {
            relationships.push({ sourceEntity: name, targetEntity: base, type: "EXTENDS" });
          } else {
            relationships.push({ sourceEntity: name, targetEntity: base, type: "IMPLEMENTS" });
          }
        });
      }
      currentClass = name;
      continue;
    }

    // Method
    if (currentClass) {
      const methodMatch = trimmed.match(/^(?:public|private|protected|internal)?\s*(?:static|virtual|override|abstract|async|new|sealed)?\s*(?:static|virtual|override|abstract|async|new|sealed)?\s*(?:(\w+(?:<[^>]*>)?(?:\[\])?)\s+)?(\w+)\s*\(([^)]*)\)\s*(?:where\s|$|\s*\{|\s*=>)/);
      if (methodMatch && methodMatch[2] && !["if", "for", "while", "switch", "catch", "return", "new"].includes(methodMatch[2])) {
        const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
        entities.push({ name: methodMatch[2], type: "METHOD", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, "").replace(/\s*=>.*$/, ""), parentName: currentClass, metadata: { returnType: methodMatch[1] || "void" } });
      }
    }
  }

  return { entities, relationships, language, filePath };
}

// ========================== Go ==========================

function parseGo(lines: string[], filePath: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let inImportBlock = false;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Package
    const pkgMatch = trimmed.match(/^package\s+(\w+)/);
    if (pkgMatch) {
      entities.push({ name: pkgMatch[1], type: "PACKAGE", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      continue;
    }

    // Import block
    if (trimmed === "import (") { inImportBlock = true; continue; }
    if (inImportBlock) {
      if (trimmed === ")") { inImportBlock = false; continue; }
      const imp = trimmed.replace(/^[\w.]+\s+/, "").replace(/['"]/g, "").trim();
      if (imp) {
        entities.push({ name: imp, type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
        relationships.push({ sourceEntity: filePath, targetEntity: imp, type: "IMPORTS" });
      }
      continue;
    }
    // Single import
    const singleImpMatch = trimmed.match(/^import\s+(?:\w+\s+)?["']([^"']+)["']/);
    if (singleImpMatch) {
      entities.push({ name: singleImpMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: singleImpMatch[1], type: "IMPORTS" });
      continue;
    }

    // Type declarations
    const typeMatch = trimmed.match(/^type\s+(\w+)\s+(struct|interface)\s*\{?/);
    if (typeMatch) {
      const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
      entities.push({ name: typeMatch[1], type: typeMatch[2] === "struct" ? "STRUCT" : "INTERFACE", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: {} });
      continue;
    }

    // Function / Method
    const funcMatch = trimmed.match(/^func\s+(?:\((\w+)\s+\*?(\w+)\)\s+)?(\w+)\s*\(([^)]*)\)/);
    if (funcMatch) {
      const endLine = findBlockEnd(lines, i);
      const isMethod = !!funcMatch[2];
      entities.push({
        name: funcMatch[3],
        type: isMethod ? "METHOD" : "FUNCTION",
        startLine: i, endLine,
        signature: trimmed.replace(/\s*\{.*$/, ""),
        parentName: isMethod ? funcMatch[2] : null,
        metadata: { receiver: funcMatch[1] || null, receiverType: funcMatch[2] || null, params: funcMatch[4] },
      });
      continue;
    }
  }

  return { entities, relationships, language: "Go", filePath };
}

// ========================== C / C++ ==========================

function parseCpp(lines: string[], filePath: string, language: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Include
    const includeMatch = trimmed.match(/^#include\s+[<"]([^>"]+)[>"]/);
    if (includeMatch) {
      entities.push({ name: includeMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: includeMatch[1], type: "IMPORTS" });
      continue;
    }

    // Namespace
    const nsMatch = trimmed.match(/^namespace\s+(\w+)/);
    if (nsMatch) {
      entities.push({ name: nsMatch[1], type: "NAMESPACE", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      continue;
    }

    // Class / Struct
    const classMatch = trimmed.match(/^(?:template\s*<[^>]*>\s*)?(?:class|struct)\s+(\w+)(?:\s*:\s*(?:public|private|protected)\s+(\w+))?/);
    if (classMatch) {
      const endLine = findBlockEnd(lines, i);
      entities.push({
        name: classMatch[1],
        type: trimmed.includes("struct") ? "STRUCT" : "CLASS",
        startLine: i, endLine,
        signature: trimmed.replace(/\s*\{.*$/, ""),
        parentName: null, metadata: {},
      });
      if (classMatch[2]) relationships.push({ sourceEntity: classMatch[1], targetEntity: classMatch[2], type: "EXTENDS" });
      currentClass = classMatch[1];
      continue;
    }

    // Function (top-level or method)
    const funcMatch = trimmed.match(/^(?:(?:static|inline|virtual|extern|const|constexpr)\s+)*(\w+(?:\s*[*&]+)?(?:\s*<[^>]*>)?)\s+(?:(\w+)::)?(\w+)\s*\(([^)]*)\)/);
    if (funcMatch && !["if", "for", "while", "switch", "return", "typedef", "using"].includes(funcMatch[3])) {
      const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
      const classScope = funcMatch[2] || currentClass;
      entities.push({
        name: funcMatch[3],
        type: classScope ? "METHOD" : "FUNCTION",
        startLine: i, endLine,
        signature: trimmed.replace(/\s*\{.*$/, ""),
        parentName: classScope || null,
        metadata: { returnType: funcMatch[1], params: funcMatch[4] },
      });
    }
  }

  return { entities, relationships, language, filePath };
}

// ========================== COBOL ==========================

function parseCOBOL(lines: string[], filePath: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim().toUpperCase();

    // Program ID
    const progMatch = trimmed.match(/PROGRAM-ID\.\s*([\w-]+)/);
    if (progMatch) {
      entities.push({ name: progMatch[1], type: "PACKAGE", startLine: i, endLine: i, signature: line.trim(), parentName: null, metadata: {} });
      continue;
    }

    // COPY statement (like import)
    const copyMatch = trimmed.match(/COPY\s+([\w-]+)/);
    if (copyMatch) {
      entities.push({ name: copyMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: line.trim(), parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: copyMatch[1], type: "IMPORTS" });
      continue;
    }

    // Section
    const sectionMatch = trimmed.match(/^([\w-]+)\s+SECTION\s*\./);
    if (sectionMatch) {
      // Find end: next SECTION or end of file
      let endLine = lines.length - 1;
      for (let j = i + 1; j < lines.length; j++) {
        if (lines[j].trim().toUpperCase().match(/([\w-]+)\s+SECTION\s*\./)) { endLine = j - 1; break; }
      }
      entities.push({ name: sectionMatch[1], type: "FUNCTION", startLine: i, endLine, signature: sectionMatch[1] + " SECTION.", parentName: null, metadata: {} });
      continue;
    }

    // Paragraph (word at start followed by period, not a keyword)
    const paraMatch = line.match(/^       ([\w-]+)\.\s*$/);
    if (paraMatch && !["DATA", "PROCEDURE", "WORKING-STORAGE", "FILE", "LINKAGE", "ENVIRONMENT", "IDENTIFICATION", "CONFIGURATION"].includes(paraMatch[1].toUpperCase())) {
      let endLine = lines.length - 1;
      for (let j = i + 1; j < lines.length; j++) {
        const nextTrimmed = lines[j].trim().toUpperCase();
        if (nextTrimmed.match(/^[\w-]+\.\s*$/) || nextTrimmed.match(/[\w-]+\s+SECTION\s*\./)) { endLine = j - 1; break; }
      }
      entities.push({ name: paraMatch[1], type: "FUNCTION", startLine: i, endLine, signature: paraMatch[1] + ".", parentName: null, metadata: {} });
      continue;
    }

    // PERFORM (like function call)
    const performMatch = trimmed.match(/PERFORM\s+([\w-]+)/);
    if (performMatch && !["UNTIL", "VARYING", "WITH"].includes(performMatch[1])) {
      relationships.push({ sourceEntity: filePath, targetEntity: performMatch[1], type: "CALLS" });
    }

    // CALL (external program call)
    const callMatch = trimmed.match(/CALL\s+['"]([\w-]+)['"]/);
    if (callMatch) {
      relationships.push({ sourceEntity: filePath, targetEntity: callMatch[1], type: "CALLS" });
    }
  }

  return { entities, relationships, language: "COBOL", filePath };
}

// ========================== PHP ==========================

function parsePHP(lines: string[], filePath: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Namespace
    const nsMatch = trimmed.match(/^namespace\s+([\w\\]+)\s*;/);
    if (nsMatch) {
      entities.push({ name: nsMatch[1], type: "NAMESPACE", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      continue;
    }

    // Use (import)
    const useMatch = trimmed.match(/^use\s+([\w\\]+)(?:\s+as\s+(\w+))?\s*;/);
    if (useMatch) {
      entities.push({ name: useMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: useMatch[1], type: "IMPORTS" });
      continue;
    }

    // Class / Interface / Trait
    const classMatch = trimmed.match(/^(?:abstract\s+|final\s+)?(?:class|interface|trait)\s+(\w+)(?:\s+extends\s+(\w+))?(?:\s+implements\s+([\w,\s\\]+))?/);
    if (classMatch) {
      const endLine = findBlockEnd(lines, i);
      entities.push({ name: classMatch[1], type: trimmed.includes("interface") ? "INTERFACE" : "CLASS", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: {} });
      if (classMatch[2]) relationships.push({ sourceEntity: classMatch[1], targetEntity: classMatch[2], type: "EXTENDS" });
      if (classMatch[3]) classMatch[3].split(",").map(s => s.trim().replace(/\\/g, "")).filter(Boolean).forEach(iface => {
        relationships.push({ sourceEntity: classMatch[1], targetEntity: iface, type: "IMPLEMENTS" });
      });
      currentClass = classMatch[1];
      continue;
    }

    // Function / Method
    const funcMatch = trimmed.match(/^(?:public|private|protected)?\s*(?:static\s+)?function\s+(\w+)\s*\(([^)]*)\)/);
    if (funcMatch) {
      const endLine = findBlockEnd(lines, i);
      entities.push({ name: funcMatch[1], type: currentClass ? "METHOD" : "FUNCTION", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: currentClass, metadata: { params: funcMatch[2] } });
    }
  }

  return { entities, relationships, language: "PHP", filePath };
}

// ========================== Ruby ==========================

function parseRuby(lines: string[], filePath: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];
  let currentClass: string | null = null;

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Require
    const reqMatch = trimmed.match(/^require(?:_relative)?\s+['"]([^'"]+)['"]/);
    if (reqMatch) {
      entities.push({ name: reqMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: reqMatch[1], type: "IMPORTS" });
      continue;
    }

    // Class / Module
    const classMatch = trimmed.match(/^(?:class|module)\s+(\w+)(?:\s*<\s*(\w+))?/);
    if (classMatch) {
      // Find matching 'end'
      let endLine = lines.length - 1;
      let depth = 1;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        if (t.match(/^(?:class|module|def|do|if|unless|while|until|for|case|begin)\b/) && !t.match(/\bend\b/)) depth++;
        if (t === "end" || t.startsWith("end ")) depth--;
        if (depth === 0) { endLine = j; break; }
      }
      entities.push({ name: classMatch[1], type: trimmed.startsWith("module") ? "NAMESPACE" : "CLASS", startLine: i, endLine, signature: trimmed, parentName: null, metadata: {} });
      if (classMatch[2]) relationships.push({ sourceEntity: classMatch[1], targetEntity: classMatch[2], type: "EXTENDS" });
      currentClass = classMatch[1];
      continue;
    }

    // Method def
    const defMatch = trimmed.match(/^def\s+(?:self\.)?(\w+[?!=]?)\s*(?:\(([^)]*)\))?/);
    if (defMatch) {
      let endLine = i;
      let depth = 1;
      for (let j = i + 1; j < lines.length; j++) {
        const t = lines[j].trim();
        if (t.match(/^(?:def|do|if|unless|while|until|for|case|begin)\b/) && !t.match(/\bend\b/)) depth++;
        if (t === "end" || t.startsWith("end ")) depth--;
        if (depth === 0) { endLine = j; break; }
      }
      entities.push({ name: defMatch[1], type: currentClass ? "METHOD" : "FUNCTION", startLine: i, endLine, signature: trimmed, parentName: currentClass, metadata: { params: defMatch[2] || "" } });
    }
  }

  return { entities, relationships, language: "Ruby", filePath };
}

// ========================== Generic Fallback ==========================

function parseGeneric(lines: string[], filePath: string, language: string): ParseResult {
  const entities: ParsedEntity[] = [];
  const relationships: ParsedRelationship[] = [];

  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();

    // Common import patterns
    const impMatch = trimmed.match(/^(?:import|require|include|use|using|#include|require_once)\s+[<"']?([^\s;>"']+)/);
    if (impMatch) {
      entities.push({ name: impMatch[1], type: "IMPORT", startLine: i, endLine: i, signature: trimmed, parentName: null, metadata: {} });
      relationships.push({ sourceEntity: filePath, targetEntity: impMatch[1], type: "IMPORTS" });
      continue;
    }

    // Common class patterns
    const classMatch = trimmed.match(/(?:class|struct|interface|trait|module)\s+(\w+)/);
    if (classMatch && !trimmed.startsWith("//") && !trimmed.startsWith("#") && !trimmed.startsWith("*")) {
      const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
      entities.push({ name: classMatch[1], type: "CLASS", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: {} });
      continue;
    }

    // Common function patterns
    const funcMatch = trimmed.match(/(?:function|func|def|fn|sub|procedure)\s+(\w+)\s*\(/);
    if (funcMatch && !trimmed.startsWith("//") && !trimmed.startsWith("#") && !trimmed.startsWith("*")) {
      const endLine = trimmed.includes("{") ? findBlockEnd(lines, i) : i;
      entities.push({ name: funcMatch[1], type: "FUNCTION", startLine: i, endLine, signature: trimmed.replace(/\s*\{.*$/, ""), parentName: null, metadata: {} });
    }
  }

  return { entities, relationships, language, filePath };
}

// ========================== Post-processing ==========================

function addContainsRelationships(result: ParseResult): void {
  const classes = result.entities.filter(e => e.type === "CLASS" || e.type === "INTERFACE" || e.type === "ENUM" || e.type === "STRUCT");

  for (const entity of result.entities) {
    if (entity.type === "METHOD" && entity.parentName) {
      result.relationships.push({ sourceEntity: entity.parentName, targetEntity: entity.name, type: "CONTAINS" });
    } else if ((entity.type === "FUNCTION" || entity.type === "METHOD") && !entity.parentName) {
      // Check if the function is inside a class by line range
      const enclosingClass = classes.find(c => entity.startLine > c.startLine && entity.endLine <= c.endLine);
      if (enclosingClass) {
        entity.parentName = enclosingClass.name;
        entity.type = "METHOD";
        result.relationships.push({ sourceEntity: enclosingClass.name, targetEntity: entity.name, type: "CONTAINS" });
      }
    }
  }
}

/**
 * Extract function call targets from code content.
 * Best-effort heuristic: finds function-call-like patterns.
 */
export function extractCallTargets(content: string, language: string | null): string[] {
  const targets = new Set<string>();
  const lang = (language || "").toLowerCase();

  // Match function calls: identifier followed by parenthesis
  const callPattern = /(?:^|[^.\w])(\w{2,})\s*\(/gm;
  let match: RegExpExecArray | null;
  while ((match = callPattern.exec(content)) !== null) {
    const name = match[1];
    // Skip common keywords
    if (["if", "for", "while", "switch", "catch", "return", "new", "throw", "typeof", "sizeof", "await", "yield", "print", "println", "printf", "console", "System", "Math", "String", "Object", "Array", "super", "this", "self"].includes(name)) continue;
    targets.add(name);
  }

  // For COBOL: PERFORM X
  if (lang === "cobol") {
    const performPattern = /PERFORM\s+([\w-]+)/gi;
    while ((match = performPattern.exec(content)) !== null) {
      if (!["UNTIL", "VARYING", "WITH", "TEST", "TIMES"].includes(match[1].toUpperCase())) {
        targets.add(match[1]);
      }
    }
  }

  return Array.from(targets);
}
