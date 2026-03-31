/**
 * Pipeline Runner — Real LLM-powered code transformation pipeline.
 *
 * Each agent step makes actual LLM API calls to analyze, transform, and
 * document source code. Files are read from MinIO, sent to the LLM, and
 * the generated output is stored back in MinIO.
 */

import { prisma } from "./prisma.js";
import { logger } from "./logger.js";
import { uploadBuffer, downloadBuffer } from "./storage.js";
import { llmText, llmJSON, extractCodeBlock, truncateSource, LLM_MODEL } from "./llm.js";
import type { Server as SocketIOServer } from "socket.io";
import { emitProjectStatus } from "./socket.js";
import type { LLMUsage } from "./llm.js";
import { buildRAGContext, formatRAGContext, isProjectIndexed } from "./code-intel.js";

interface PipelineContext {
  projectId: string;
  tenantId: string;
  io: SocketIOServer;
  sourceLanguage: string;
  targetLanguage: string;
  targetVersion: string;
  targetFramework: string;
  archStyle: string;
  /** Accumulated analysis results for later stages */
  analysisOutput: Record<string, unknown> | null;
  compatibilityOutput: Record<string, unknown> | null;
  totalTokensUsed: number;
}

// ========================== PROMPTS ==========================

const ANALYSIS_SYSTEM_PROMPT = `You are a senior software analyst specializing in legacy code reverse engineering.
Analyze the provided source code files and extract:

1. Business rules as plain-English statements with confidence scores
2. Domain classification (BANKING, INSURANCE, HEALTHCARE, LOGISTICS, RETAIL, ENTERPRISE, etc.)
3. Data flow patterns and important dependencies
4. Code complexity assessment and anti-patterns
5. Key data structures and their relationships
6. Detect the language version (e.g., Java 8, Python 2.7, C# .NET Framework 4.8)
7. Detect frameworks and libraries used (e.g., Spring MVC, Hibernate, Django, Express)
8. Identify upgrade opportunities with rationale and effort estimate

Output MUST be valid JSON with this exact structure:
{
  "business_rules": [{"rule_id": "BR001", "type": "VALIDATION|CALCULATION|WORKFLOW|AUTHORIZATION|DATA_INTEGRITY", "description": "...", "confidence": 0.0-1.0, "source_file": "..."}],
  "domain": {"primary": "...", "secondary": ["..."], "confidence": 0.0-1.0},
  "data_structures": [{"name": "...", "type": "record|table|class|struct", "fields_count": 0, "description": "..."}],
  "patterns": [{"type": "...", "description": "...", "severity": "INFO|LOW|MEDIUM|HIGH"}],
  "complexity_score": 0.0-10.0,
  "total_functions": 0,
  "total_data_structures": 0,
  "detected_version": "version string e.g. 8, 2.7, 4.8 — empty string if unknown",
  "detected_frameworks": ["framework or library names found in the code"],
  "upgrade_opportunities": [{"from_version": "current version", "to_version": "recommended version", "reason": "why upgrade is beneficial", "effort": "LOW|MEDIUM|HIGH", "framework": "recommended target framework or empty"}],
  "recommendations": ["..."]
}`;

const COMPATIBILITY_SYSTEM_PROMPT = `You are an expert in software migration and compatibility analysis.
Given source code in {source_language} that will be transformed to {target_language}, analyze:

1. API/library compatibility issues between source and target
2. Language feature gaps that need workarounds
3. Data type mapping challenges (especially precision-sensitive types like decimal/currency)
4. Deprecated or unavailable patterns in the target language
5. Estimated migration effort per file

Output MUST be valid JSON:
{
  "compatible_apis": 0,
  "incompatible_apis": 0,
  "deprecated_patterns": 0,
  "migration_effort": "LOW|MEDIUM|HIGH|VERY_HIGH",
  "type_mappings": [{"source_type": "...", "target_type": "...", "notes": "..."}],
  "breaking_changes": [{"api": "...", "severity": "LOW|MEDIUM|HIGH", "suggestion": "..."}],
  "feature_gaps": [{"feature": "...", "workaround": "..."}],
  "risk_score": 0.0-10.0
}`;

const CODE_CONVERSION_SYSTEM_PROMPT = `You are an expert {target_language} developer performing production-quality code conversion.
Convert the following {source_language} source code to {target_language}.

Target profile:
- Language: {target_language} {target_version}
- Framework: {target_framework}
- Architecture: {arch_style}

CRITICAL RULES:
1. Preserve ALL business logic EXACTLY — no logic changes, no simplifications
2. Use idiomatic {target_language} patterns and naming conventions
3. Generate COMPLETE, COMPILABLE code — no placeholders, no TODOs, no stubs
4. Use appropriate decimal/BigDecimal type for ALL monetary/financial values (NEVER use float/double)
5. Implement proper exception/error handling following {target_language} best practices
6. Add documentation comments for all public methods explaining what the original code did
7. Maintain the same algorithmic flow — do not "optimize" or restructure business logic
8. If the source has I/O operations, convert them to the {target_language} equivalent
9. Include all necessary imports/using statements
10. If the source file defines data structures (COBOL copybooks, C structs, etc.), convert them to proper {target_language} classes/records
11. Structure the code following {target_framework} conventions (e.g. for FastAPI use proper router functions, Pydantic models; for Spring Boot use @Service, @Controller, @Entity, etc.)
12. Name files and classes according to {target_language} conventions (e.g. snake_case for Python, PascalCase for Java/C#)

Output ONLY the converted code. Do NOT include any explanations or markdown formatting.`;

const VERSION_UPGRADE_SYSTEM_PROMPT = `You are an expert {target_language} developer specializing in modernizing and upgrading code across language versions.
Upgrade the following {source_language} {source_version} code to {target_language} {target_version}.

This is a SAME-LANGUAGE VERSION UPGRADE — the language remains {target_language}, but you must modernize the code to use {target_version} features and best practices.

Key Focus Areas:
- Replace deprecated APIs with modern equivalents
- Use new language features (records, sealed classes, pattern matching, var, switch expressions, text blocks for Java; f-strings, walrus operator, type hints, match/case, async for Python; etc.)
- Update library imports and dependencies to the latest compatible versions
- Modernize error handling patterns
- Apply current coding standards and best practices
- If a framework is specified ({target_framework}), also upgrade to the latest framework patterns and APIs

CRITICAL RULES:
1. Preserve ALL business logic EXACTLY — no logic changes, no simplifications
2. Generate COMPLETE, COMPILABLE code — no placeholders, no TODOs
3. Use only features available in {target_language} {target_version}
4. Include all necessary imports
5. Add comments where significant API changes were made (// Upgraded from X to Y)

Output ONLY the upgraded code. Do NOT include any explanations or markdown formatting.`;

const MODULIZER_SYSTEM_PROMPT = `You are a software architect specializing in project structuring and modularization for {target_language} {target_framework} projects.

Given the list of converted source files and their contents, your job is to:
1. Plan a proper {target_language} {target_framework} project layout following idiomatic conventions
2. Reorganize/restructure the converted files into the correct package/module structure
3. Generate all necessary framework entry points, configuration files, and build files
4. Create a proper build file ({build_file_type}), Dockerfile, and README

Architecture style: {arch_style}

For each converted file, you MUST decide:
- The NEW path where it should live in the target project (e.g. src/main/java/com/app/service/AccountService.java or app/routers/accounts.py)
- Any modifications needed to imports/package declarations to match the new structure

Output MUST be valid JSON:
{
  "project_structure": {
    "description": "Brief description of the project layout",
    "root_package": "com.app or app or src etc"
  },
  "file_mappings": [
    {
      "original_path": "original converted file path",
      "new_path": "new path in target project structure",
      "modifications": "any import/package changes needed (brief description)"
    }
  ],
  "new_files": [
    {
      "path": "path for new file (e.g. app/main.py, src/main/java/com/app/Application.java)",
      "content": "complete file content",
      "purpose": "entry point / config / router registration / etc"
    }
  ],
  "build_file": {"filename": "...", "content": "..."},
  "dockerfile": {"filename": "Dockerfile", "content": "..."},
  "readme": {"filename": "README.md", "content": "..."},
  "additional_files": [{"filename": "...", "content": "..."}]
}`;

const REPORT_SYSTEM_PROMPT = `You are a technical writer creating a comprehensive transformation report.
Given the transformation details, produce a detailed Markdown report covering:

1. Executive Summary
2. Source Code Analysis (languages, LOC, complexity)
3. Business Rules Preserved (list each rule)
4. Transformation Decisions (what changed and why)
5. Compatibility Notes (breaking changes, workarounds applied)
6. Architecture of the output project
7. Testing Recommendations
8. Known Limitations and Manual Review Items

Be thorough and specific. Reference actual file names, function names, and business rules.`;

// ========================== DOCUMENTATION PROMPTS ==========================

const OOP_LANGUAGES = new Set([
  "Java", "C#", "Python", "C++", "Kotlin", "TypeScript", "JavaScript",
  "VB.NET", "Ruby", "Swift", "Scala", "PHP", "Delphi",
]);

function getFileDocPrompt(language: string): string {
  const isOOP = OOP_LANGUAGES.has(language);

  return `You are a senior technical documentation engineer. Generate comprehensive documentation for a single source code file.

For the given source file, produce a detailed Markdown document that includes:

1. **File Overview** — Purpose, module/package, primary responsibility
2. **Classes/Structures** — For each class/struct/record: description, fields, methods with signatures and purpose
3. **Functions/Procedures** — For each function: description, parameters, return values, side effects, business logic
4. **Dependencies** — External libraries, internal modules, database tables, file I/O
5. **Business Rules** — Any validation, calculation, or workflow rules embedded in the code
${isOOP
    ? `6. **UML Class Diagram** (Mermaid syntax) — Show classes with fields, methods, visibility modifiers (+/-/#), and inheritance/composition/association relationships
7. **UML Sequence Diagram** (Mermaid syntax) — Show the main flow/interactions for the primary method(s)`
    : `6. **Flowchart** (Mermaid syntax) — Show the main program flow, decision points, and processing steps
7. **Data Flow Diagram** (Mermaid syntax) — Show how data moves through procedures/paragraphs/sections`}
8. **Data Flow** — How data moves through this file
9. **Error Handling** — Exception/error patterns used
10. **Notes** — Complexity, potential issues, refactoring suggestions

Output ONLY valid Markdown. Use Mermaid code blocks for diagrams (\`\`\`mermaid ... \`\`\`).
${isOOP
    ? "Generate detailed UML class diagrams showing all class relationships, inheritance hierarchies, and composition."
    : "Do NOT generate UML class diagrams for non-OOP code. Use flowcharts and data flow diagrams instead."}`;
}

function getProjectDocPrompt(hasOOPFiles: boolean): string {
  return `You are a senior technical architect producing an executive-level project documentation.

Given the full analysis of source code files, produce a comprehensive project-level Markdown document:

1. **Executive Summary** — Project purpose, scale (files, LOC), primary domain, key findings
2. **Architecture Overview** — How files/modules relate, layering, data flow between components
3. **UML Package Diagram** (Mermaid) — Show major packages/modules and their dependencies
4. **UML Component Diagram** (Mermaid) — Show high-level components and their interfaces
${hasOOPFiles
    ? `5. **UML Class Diagram** (Mermaid) — Consolidated view of main classes across the project, showing inheritance, composition, and association relationships`
    : `5. **Module Relationship Diagram** (Mermaid) — Show programs/procedures/modules and their call relationships`}
6. **Domain Model** — Key business entities and their relationships
7. **Business Rules Summary** — All extracted business rules, grouped by domain
8. **Data Flow Diagram** (Mermaid flowchart) — How data moves through the system
9. **Entry Points & APIs** — Main entry points, exposed APIs, batch jobs
10. **Dependencies & External Systems** — External services, databases, file systems, message queues
11. **Code Quality Assessment** — Complexity metrics, anti-patterns, dead code, duplications
12. **Technology Stack** — Languages, frameworks, libraries detected
13. **Recommendations** — Modernization opportunities, refactoring suggestions, risk areas

Output ONLY valid Markdown. Use Mermaid code blocks for all diagrams (\`\`\`mermaid ... \`\`\`).
Make the Mermaid diagrams detailed and accurate based on the actual code analysis.`;
}

// ========================== HELPERS ==========================

const TARGET_EXT_MAP: Record<string, string> = {
  Java: ".java", "C#": ".cs", Python: ".py", TypeScript: ".ts",
  JavaScript: ".js", Go: ".go", Rust: ".rs", Kotlin: ".kt",
};

/** Maximum characters per LLM input chunk (~60K chars ≈ 15K tokens, leaves room for response) */
const MAX_INPUT_CHARS = 60000;
/** Maximum characters for a single file in a combined summary */
const MAX_FILE_SUMMARY_CHARS = 12000;
/** Maximum total chars for combined multi-file summaries */
const MAX_COMBINED_SUMMARY_CHARS = 100000;

function getOutputPath(sourcePath: string, targetLang: string): string {
  const ext = TARGET_EXT_MAP[targetLang] || ".java";
  const normalized = sourcePath.replace(/\\/g, "/");
  const dotIdx = normalized.lastIndexOf(".");
  const base = dotIdx > 0 ? normalized.substring(0, dotIdx) : normalized;
  return base + ext;
}

function getBuildFileType(lang: string): string {
  const map: Record<string, string> = {
    Java: "pom.xml (Maven)", "C#": ".csproj (MSBuild)", Python: "pyproject.toml",
    TypeScript: "package.json", JavaScript: "package.json",
    Go: "go.mod", Rust: "Cargo.toml", Kotlin: "build.gradle.kts",
  };
  return map[lang] || "pom.xml (Maven)";
}

function accumulateUsage(ctx: PipelineContext, usage: LLMUsage): void {
  ctx.totalTokensUsed += usage.totalTokens;
}

/**
 * Split large source files into overlapping chunks for multi-pass LLM processing.
 * Each chunk has ~500 chars overlap to maintain context across boundaries.
 */
function chunkSourceCode(code: string, maxChunkChars: number = MAX_INPUT_CHARS): string[] {
  if (code.length <= maxChunkChars) return [code];

  const overlap = 500;
  const chunks: string[] = [];
  let offset = 0;

  while (offset < code.length) {
    const end = Math.min(offset + maxChunkChars, code.length);
    // Try to break at a newline to avoid splitting mid-line
    let breakPoint = end;
    if (end < code.length) {
      const lastNewline = code.lastIndexOf("\n", end);
      if (lastNewline > offset + maxChunkChars * 0.8) {
        breakPoint = lastNewline + 1;
      }
    }
    chunks.push(code.slice(offset, breakPoint));
    offset = breakPoint - overlap;
    if (offset < 0) offset = 0;
    if (breakPoint >= code.length) break;
  }

  return chunks;
}

/**
 * Extract a structural signature from source code (class/function names, imports).
 * Used for modulizer so it can see the shape of files without full content.
 */
function extractFileSignature(code: string, language: string | null): string {
  const lines = code.split("\n");
  const sig: string[] = [];
  const lang = (language || "").toLowerCase();

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith("*") || trimmed.startsWith("#")) continue;

    // Imports
    if (trimmed.startsWith("import ") || trimmed.startsWith("from ") || trimmed.startsWith("using ") || trimmed.startsWith("require(")) {
      sig.push(trimmed);
      continue;
    }

    // Class/interface/enum declarations
    if (/^(public |private |protected |abstract |static |final |sealed |open |data )*(class |interface |enum |struct |record |trait |object )/.test(trimmed)) {
      sig.push(trimmed.replace(/\{.*$/, "{...}"));
      continue;
    }

    // Python class/def
    if (lang === "python" && (trimmed.startsWith("class ") || trimmed.startsWith("def ") || trimmed.startsWith("async def "))) {
      sig.push(trimmed.replace(/:.*$/, ":"));
      continue;
    }

    // Function/method declarations (Java, C#, TypeScript, Go, Rust)
    if (/^(public |private |protected |static |async |export )*(function |func |fn |void |int |string |String |List|Map|boolean |double |float )/.test(trimmed)) {
      sig.push(trimmed.replace(/\{.*$/, "{...}"));
      continue;
    }

    // Go func
    if (trimmed.startsWith("func ")) {
      sig.push(trimmed.replace(/\{.*$/, "{...}"));
      continue;
    }

    // Package/module declarations
    if (trimmed.startsWith("package ") || trimmed.startsWith("module ") || trimmed.startsWith("namespace ")) {
      sig.push(trimmed);
      continue;
    }

    // Decorators/annotations
    if (trimmed.startsWith("@") && trimmed.length < 200) {
      sig.push(trimmed);
      continue;
    }

    // Exports
    if (trimmed.startsWith("export ") || trimmed.startsWith("module.exports")) {
      sig.push(trimmed.length > 200 ? trimmed.slice(0, 200) + "..." : trimmed);
      continue;
    }
  }

  return sig.join("\n");
}

// ========================== PIPELINE ==========================

export async function runPipeline(projectId: string, io: SocketIOServer): Promise<void> {
  let ctx: PipelineContext | null = null;

  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) {
      logger.error("Pipeline: project not found", { projectId });
      return;
    }

    ctx = {
      projectId,
      tenantId: project.tenantId,
      io,
      sourceLanguage: project.sourceLanguage || "Unknown",
      targetLanguage: project.targetLanguage || "Java",
      targetVersion: project.targetVersion || "",
      targetFramework: project.targetFramework || "",
      archStyle: project.archStyle || "monolith",
      analysisOutput: null,
      compatibilityOutput: null,
      totalTokensUsed: 0,
    };

    logger.info("Pipeline starting (LLM-powered)", {
      projectId,
      sourceLanguage: ctx.sourceLanguage,
      targetLanguage: ctx.targetLanguage,
      model: LLM_MODEL,
    });

    // Load all source files for this project
    const sourceFiles = await prisma.file.findMany({
      where: { projectId, status: "PARSED" },
    });

    if (sourceFiles.length === 0) {
      throw new Error("No parsed source files found for this project");
    }

    // Read source contents from MinIO (batch load)
    const fileContents: Map<string, string> = new Map();
    for (const f of sourceFiles) {
      if (f.sourceStorageKey) {
        try {
          const buf = await downloadBuffer(f.sourceStorageKey);
          fileContents.set(f.id, buf.toString("utf-8"));
        } catch (err) {
          logger.warn("Failed to read source file", { fileId: f.id, key: f.sourceStorageKey });
          fileContents.set(f.id, `// [File could not be read: ${f.path}]`);
        }
      }
    }

    // Build a combined source summary for analysis — use full file content up to generous limits
    const sourceSummary = sourceFiles.map((f) => {
      const content = fileContents.get(f.id) || "";
      return `=== FILE: ${f.path} (${f.language || "unknown"}, ${f.loc} LOC) ===\n${truncateSource(content, MAX_FILE_SUMMARY_CHARS)}`;
    }).join("\n\n");

    // ===== Step 1: ANALYSIS AGENT =====
    await stepAnalysis(ctx, sourceSummary);

    // ===== Step 2: COMPATIBILITY AGENT =====
    await stepCompatibility(ctx, sourceSummary);

    // ===== Step 3: REVIEW GATE — Pause for human approval =====
    await stepReviewGate(ctx);

    // Pipeline pauses here. The review gate is now PENDING.
    // When the user approves via POST /transform/:id/approve,
    // resumePipelineAfterReview() continues from Step 4 onward.
    // The pipeline function returns here — the rest runs after approval.

    logger.info("Pipeline paused at review gate, waiting for human approval", { projectId });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error("Pipeline failed", { projectId, error: msg, stack: (err as Error).stack });

    await prisma.project.update({
      where: { id: projectId },
      data: { status: "FAILED" },
    }).catch(() => {});

    emitProjectStatus(io, projectId, { status: "FAILED", progress: 0, message: `Pipeline failed: ${msg}` });
  }
}

/**
 * Resume pipeline after human approves the review gate.
 * Picks up from Step 4 (Convertor) onward.
 */
export async function resumePipelineAfterReview(projectId: string, io: SocketIOServer): Promise<void> {
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) {
      logger.error("Resume pipeline: project not found", { projectId });
      return;
    }

    const ctx: PipelineContext = {
      projectId,
      tenantId: project.tenantId,
      io,
      sourceLanguage: project.sourceLanguage || "Unknown",
      targetLanguage: project.targetLanguage || "Java",
      targetVersion: project.targetVersion || "",
      targetFramework: project.targetFramework || "",
      archStyle: project.archStyle || "monolith",
      analysisOutput: null,
      compatibilityOutput: null,
      totalTokensUsed: 0,
    };

    // Recover analysis/compatibility output from previous agent runs
    const prevRuns = await prisma.agentRun.findMany({
      where: { projectId, status: "COMPLETED" },
      select: { agentType: true, output: true },
    });
    for (const run of prevRuns) {
      if (run.agentType === "ANALYSIS" && run.output) ctx.analysisOutput = run.output as Record<string, unknown>;
      if (run.agentType === "COMPATIBILITY" && run.output) ctx.compatibilityOutput = run.output as Record<string, unknown>;
    }

    // Update project status
    await prisma.project.update({ where: { id: projectId }, data: { status: "TRANSFORMING" as any } });
    emitProjectStatus(io, projectId, { status: "TRANSFORMING", progress: 48, message: "Review approved! Starting code conversion..." });

    // Load source files & contents
    const sourceFiles = await prisma.file.findMany({
      where: { projectId, status: "PARSED" },
    });

    const fileContents: Map<string, string> = new Map();
    for (const f of sourceFiles) {
      if (f.sourceStorageKey) {
        try {
          const buf = await downloadBuffer(f.sourceStorageKey);
          fileContents.set(f.id, buf.toString("utf-8"));
        } catch {
          fileContents.set(f.id, `// [File could not be read: ${f.path}]`);
        }
      }
    }

    // ===== Step 4: CONVERTOR AGENT =====
    await stepConvertor(ctx, sourceFiles, fileContents);

    // ===== Step 5: MODULIZER AGENT =====
    await stepModulizer(ctx, sourceFiles);

    // ===== Step 6: REPORTING AGENT =====
    await stepReporting(ctx, sourceFiles);

    // ===== Complete =====
    await prisma.project.update({
      where: { id: projectId },
      data: {
        status: "COMPLETED",
        transformedLoc: project.totalLoc,
        completedAt: new Date(),
      },
    });

    emitProjectStatus(io, projectId, { status: "COMPLETED", progress: 100, message: "Transformation complete!" });
    logger.info("Pipeline completed (after review)", {
      projectId,
      totalFiles: sourceFiles.length,
      totalTokensUsed: ctx.totalTokensUsed,
    });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error("Pipeline failed (post-review)", { projectId, error: msg, stack: (err as Error).stack });

    await prisma.project.update({
      where: { id: projectId },
      data: { status: "FAILED" },
    }).catch(() => {});

    emitProjectStatus(io, projectId, { status: "FAILED", progress: 0, message: `Pipeline failed: ${msg}` });
  }
}

// ========================== STEP IMPLEMENTATIONS ==========================

async function stepAnalysis(ctx: PipelineContext, sourceSummary: string): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "ANALYSIS", status: "RUNNING", startedAt },
  });

  await prisma.project.update({ where: { id: ctx.projectId }, data: { status: "ANALYZING" as any } });
  emitProjectStatus(ctx.io, ctx.projectId, {
    status: "ANALYZING", progress: 10,
    message: `Analyzing ${ctx.sourceLanguage} source code with AI...`,
  });

  logger.info("Analysis agent: calling LLM", { projectId: ctx.projectId });

  // Enrich analysis with code intelligence graph summary if available
  let graphSummary = "";
  try {
    const indexed = await isProjectIndexed(ctx.projectId);
    if (indexed) {
      const entityCounts = await prisma.codeEntity.groupBy({
        by: ["type"],
        where: { projectId: ctx.projectId },
        _count: { id: true },
      });
      const relCounts = await prisma.codeRelationship.groupBy({
        by: ["type"],
        where: { projectId: ctx.projectId },
        _count: { id: true },
      });
      graphSummary = "\n\n=== PARSED CODE STRUCTURE ===\nEntities: " +
        entityCounts.map(e => `${e.type}: ${e._count.id}`).join(", ") +
        "\nRelationships: " +
        relCounts.map(r => `${r.type}: ${r._count.id}`).join(", ");
    }
  } catch {
    // Non-critical
  }

  const result = await llmJSON(
    [
      { role: "system", content: ANALYSIS_SYSTEM_PROMPT },
      { role: "user", content: `Analyze the following ${ctx.sourceLanguage} source code:${graphSummary}\n\n${truncateSource(sourceSummary, MAX_COMBINED_SUMMARY_CHARS)}` },
    ],
    { maxTokens: 8192 }
  );

  accumulateUsage(ctx, result.usage);
  ctx.analysisOutput = result.parsed as Record<string, unknown>;

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: result.parsed as any,
      tokensUsed: result.usage.totalTokens,
      modelUsed: result.model,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "ANALYZING", progress: 25, message: "Analysis complete. Running compatibility check..." });
  logger.info("Analysis agent completed", { projectId: ctx.projectId, tokens: result.usage.totalTokens });
}

async function stepCompatibility(ctx: PipelineContext, sourceSummary: string): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "COMPATIBILITY", status: "RUNNING", startedAt },
  });

  emitProjectStatus(ctx.io, ctx.projectId, {
    status: "ANALYZING", progress: 30,
    message: `Checking compatibility: ${ctx.sourceLanguage} → ${ctx.targetLanguage}...`,
  });

  const systemPrompt = COMPATIBILITY_SYSTEM_PROMPT
    .replace(/{source_language}/g, ctx.sourceLanguage)
    .replace(/{target_language}/g, ctx.targetLanguage);

  const result = await llmJSON(
    [
      { role: "system", content: systemPrompt },
      { role: "user", content: `Source code to analyze for ${ctx.sourceLanguage} → ${ctx.targetLanguage} migration:\n\n${truncateSource(sourceSummary, MAX_COMBINED_SUMMARY_CHARS)}` },
    ],
    { maxTokens: 8192 }
  );

  accumulateUsage(ctx, result.usage);
  ctx.compatibilityOutput = result.parsed as Record<string, unknown>;

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: result.parsed as any,
      tokensUsed: result.usage.totalTokens,
      modelUsed: result.model,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "ANALYZING", progress: 40, message: "Compatibility analysis done." });
  logger.info("Compatibility agent completed", { projectId: ctx.projectId, tokens: result.usage.totalTokens });
}

async function stepReviewGate(ctx: PipelineContext): Promise<void> {
  await prisma.project.update({ where: { id: ctx.projectId }, data: { status: "AWAITING_REVIEW" as any } });

  emitProjectStatus(ctx.io, ctx.projectId, {
    status: "AWAITING_REVIEW", progress: 45,
    message: "Analysis complete — awaiting your review before code transformation begins.",
  });

  await prisma.reviewGate.create({
    data: {
      projectId: ctx.projectId,
      stage: "post_analysis",
      status: "PENDING",
      summary: {
        analysis: ctx.analysisOutput ?? {},
        compatibility: ctx.compatibilityOutput ?? {},
      } as any,
    },
  });

  logger.info("Review gate created (PENDING — waiting for human approval)", { projectId: ctx.projectId });
}

async function stepConvertor(
  ctx: PipelineContext,
  sourceFiles: Array<{ id: string; path: string; filename: string; language: string | null; loc: number; sourceStorageKey: string | null }>,
  fileContents: Map<string, string>,
): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "CONVERTOR", status: "RUNNING", startedAt },
  });

  let totalConvertorTokens = 0;
  let convertedCount = 0;
  const totalFiles = sourceFiles.length;

  for (const srcFile of sourceFiles) {
    convertedCount++;
    const pct = 45 + Math.round((convertedCount / totalFiles) * 30); // progress 45→75

    emitProjectStatus(ctx.io, ctx.projectId, {
      status: "TRANSFORMING",
      progress: pct,
      message: `Converting file ${convertedCount}/${totalFiles}: ${srcFile.filename}`,
    });

    const sourceCode = fileContents.get(srcFile.id) || "";

    // Skip non-code files (config, data, text)
    const skipLangs = new Set(["JSON", "YAML", "XML", "Markdown", "Text", "HTML", "CSS", "SCSS"]);
    if (srcFile.language && skipLangs.has(srcFile.language)) {
      // Copy config/data files as-is to output
      const outputKey = `${ctx.tenantId}/${ctx.projectId}/output/${srcFile.path}`;
      await uploadBuffer(outputKey, Buffer.from(sourceCode, "utf-8"), "text/plain");
      await prisma.file.update({
        where: { id: srcFile.id },
        data: { outputStorageKey: outputKey, status: "TRANSFORMED" },
      });
      continue;
    }

    // Build the code conversion prompt
    const isVersionUpgrade = (srcFile.language || ctx.sourceLanguage).toLowerCase() === ctx.targetLanguage.toLowerCase();
    const promptTemplate = isVersionUpgrade ? VERSION_UPGRADE_SYSTEM_PROMPT : CODE_CONVERSION_SYSTEM_PROMPT;
    const systemPrompt = promptTemplate
      .replace(/{source_language}/g, srcFile.language || ctx.sourceLanguage)
      .replace(/{source_version}/g, "") // source version not always known
      .replace(/{target_language}/g, ctx.targetLanguage)
      .replace(/{target_version}/g, ctx.targetVersion)
      .replace(/{target_framework}/g, ctx.targetFramework || "standard library")
      .replace(/{arch_style}/g, ctx.archStyle);

    let contextInfo = "";
    if (ctx.analysisOutput) {
      const rules = (ctx.analysisOutput.business_rules as Array<Record<string, unknown>>) || [];
      const fileRules = rules.filter((r) => r.source_file === srcFile.path);
      if (fileRules.length > 0) {
        contextInfo = `\n\nBusiness rules identified in this file:\n${fileRules.map((r) => `- [${r.rule_id}] ${r.description}`).join("\n")}`;
      }
    }

    // Build RAG context from code intelligence (parsed entities, graph, embeddings)
    try {
      const ragCtx = await buildRAGContext(srcFile.id, ctx.projectId, sourceCode);
      const ragStr = formatRAGContext(ragCtx, 15000);
      if (ragStr.trim().length > 0) {
        contextInfo += `\n\n=== CODE INTELLIGENCE CONTEXT ===\n${ragStr}`;
      }
    } catch (err) {
      logger.debug("RAG context unavailable for conversion", { file: srcFile.path, error: (err as Error).message });
    }

    try {
      // Use chunked conversion for large files to ensure complete output
      const chunks = chunkSourceCode(sourceCode, MAX_INPUT_CHARS);
      let convertedCode: string;

      if (chunks.length === 1) {
        // Single-pass: file fits in one LLM call
        const result = await llmText(
          [
            { role: "system", content: systemPrompt },
            {
              role: "user",
              content: `Convert this ${srcFile.language || ctx.sourceLanguage} file (${srcFile.path}) to ${ctx.targetLanguage}:${contextInfo}\n\n${chunks[0]}`,
            },
          ],
          { maxTokens: 16384 }
        );
        accumulateUsage(ctx, result.usage);
        totalConvertorTokens += result.usage.totalTokens;
        convertedCode = extractCodeBlock(result.content);
      } else {
        // Multi-pass: convert each chunk, then merge
        logger.info("Large file — multi-pass conversion", { file: srcFile.path, chunks: chunks.length, totalChars: sourceCode.length });
        const convertedChunks: string[] = [];

        for (let ci = 0; ci < chunks.length; ci++) {
          const chunkLabel = `chunk ${ci + 1}/${chunks.length}`;
          const chunkPrompt = ci === 0
            ? `Convert this ${srcFile.language || ctx.sourceLanguage} file (${srcFile.path}) to ${ctx.targetLanguage}. This is a LARGE file being sent in ${chunks.length} parts. This is ${chunkLabel} — convert this section and I will send the rest.${contextInfo}\n\n${chunks[ci]}`
            : `Continue converting the SAME file (${srcFile.path}). This is ${chunkLabel}. Continue from where you left off — do NOT repeat imports or class declarations already generated. Output ONLY the new converted code for this section:\n\n${chunks[ci]}`;

          const result = await llmText(
            [
              { role: "system", content: systemPrompt },
              { role: "user", content: chunkPrompt },
            ],
            { maxTokens: 16384 }
          );
          accumulateUsage(ctx, result.usage);
          totalConvertorTokens += result.usage.totalTokens;
          convertedChunks.push(extractCodeBlock(result.content));
        }

        convertedCode = convertedChunks.join("\n\n");
      }

      const convertedCode_clean = extractCodeBlock(convertedCode);

      // Upload converted file to MinIO
      const outputPath = getOutputPath(srcFile.path, ctx.targetLanguage);
      const outputKey = `${ctx.tenantId}/${ctx.projectId}/output/${outputPath}`;
      await uploadBuffer(outputKey, Buffer.from(convertedCode_clean, "utf-8"), "text/plain");

      await prisma.file.update({
        where: { id: srcFile.id },
        data: { outputStorageKey: outputKey, status: "TRANSFORMED" },
      });

      logger.info("File converted", { file: srcFile.path, outputPath, chars: convertedCode_clean.length });

    } catch (err) {
      logger.error("File conversion failed", { file: srcFile.path, error: (err as Error).message });
      // Mark file as failed but continue pipeline
      await prisma.file.update({
        where: { id: srcFile.id },
        data: { status: "FAILED", errorMessage: (err as Error).message },
      });
    }
  }

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: {
        files_converted: convertedCount,
        target_language: ctx.targetLanguage,
        total_tokens: totalConvertorTokens,
      } as any,
      tokensUsed: totalConvertorTokens,
      modelUsed: LLM_MODEL,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "TRANSFORMING", progress: 78, message: "Code conversion complete. Generating project scaffolding..." });
  logger.info("Convertor agent completed", { projectId: ctx.projectId, files: convertedCount, tokens: totalConvertorTokens });
}

async function stepModulizer(
  ctx: PipelineContext,
  sourceFiles: Array<{ id: string; path: string; filename: string; language: string | null }>,
): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "MODULIZER", status: "RUNNING", startedAt },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "TRANSFORMING", progress: 82, message: "Restructuring project for target framework..." });

  // Load all converted output files — use structural signatures instead of full content
  // so the LLM can understand the shape of the project without massive token usage
  const convertedFiles = await prisma.file.findMany({
    where: { projectId: ctx.projectId, status: "TRANSFORMED", outputStorageKey: { not: null } },
  });

  const fileList: Array<{ path: string; content: string }> = [];
  for (const f of convertedFiles) {
    if (f.outputStorageKey) {
      try {
        const buf = await downloadBuffer(f.outputStorageKey);
        const fullContent = buf.toString("utf-8");
        const outputPath = f.outputStorageKey.split("/output/").pop() || f.path;
        // Use structural signature + first portion of actual code for context
        const signature = extractFileSignature(fullContent, f.language);
        const codePreview = truncateSource(fullContent, 8000);
        fileList.push({ path: outputPath, content: `// SIGNATURE:\n${signature}\n\n// CODE:\n${codePreview}` });
      } catch {
        const outputPath = getOutputPath(f.path, ctx.targetLanguage);
        fileList.push({ path: outputPath, content: "// [Could not read file]" });
      }
    }
  }

  const buildFileType = getBuildFileType(ctx.targetLanguage);

  const systemPrompt = MODULIZER_SYSTEM_PROMPT
    .replace(/{target_language}/g, ctx.targetLanguage)
    .replace(/{target_framework}/g, ctx.targetFramework || "standard")
    .replace(/{build_file_type}/g, buildFileType)
    .replace(/{arch_style}/g, ctx.archStyle);

  const filesSummary = fileList.map((f) => `=== FILE: ${f.path} ===\n${f.content}`).join("\n\n");

  const result = await llmJSON(
    [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content: `Restructure this ${ctx.targetLanguage} ${ctx.targetFramework || ""} project (${ctx.archStyle} architecture).

Original source language: ${ctx.sourceLanguage}
Target: ${ctx.targetLanguage} ${ctx.targetVersion}
Framework: ${ctx.targetFramework || "standard library"}
Architecture: ${ctx.archStyle}
Total converted files: ${fileList.length}

Converted files and their contents:

${truncateSource(filesSummary, MAX_COMBINED_SUMMARY_CHARS)}`,
      },
    ],
    { maxTokens: 16384 }
  );

  accumulateUsage(ctx, result.usage);

  const modulizerOutput = result.parsed as {
    project_structure?: { description?: string; root_package?: string };
    file_mappings?: Array<{ original_path: string; new_path: string; modifications?: string }>;
    new_files?: Array<{ path: string; content: string; purpose?: string }>;
    build_file?: { filename: string; content: string };
    dockerfile?: { filename: string; content: string };
    readme?: { filename: string; content: string };
    additional_files?: Array<{ filename: string; content: string }>;
  };

  // Apply file restructuring: move converted files to their new paths
  const fileMappings = modulizerOutput.file_mappings || [];
  let movedCount = 0;
  for (const mapping of fileMappings) {
    // Find the converted file with matching output path
    const matchingFile = convertedFiles.find((f) => {
      const currentOutputPath = f.outputStorageKey?.split("/output/").pop() || "";
      return currentOutputPath === mapping.original_path || f.path === mapping.original_path;
    });

    if (matchingFile && matchingFile.outputStorageKey && mapping.new_path !== mapping.original_path) {
      try {
        // Read the current output
        const buf = await downloadBuffer(matchingFile.outputStorageKey);

        // Upload to new path
        const newKey = `${ctx.tenantId}/${ctx.projectId}/output/${mapping.new_path}`;
        await uploadBuffer(newKey, buf, "text/plain");

        // Update DB record
        await prisma.file.update({
          where: { id: matchingFile.id },
          data: { outputStorageKey: newKey },
        });

        movedCount++;
        logger.info("File restructured", { from: mapping.original_path, to: mapping.new_path });
      } catch (err) {
        logger.warn("Failed to restructure file", { from: mapping.original_path, to: mapping.new_path, error: (err as Error).message });
      }
    }
  }

  // Upload new framework files (entry points, configs, routers, etc.) and create DB records
  const newFiles = modulizerOutput.new_files || [];
  for (const nf of newFiles) {
    const key = `${ctx.tenantId}/${ctx.projectId}/output/${nf.path}`;
    const buf = Buffer.from(nf.content, "utf-8");
    await uploadBuffer(key, buf, "text/plain");

    const filename = nf.path.split("/").pop() || nf.path;
    const ext = filename.includes(".") ? "." + filename.split(".").pop() : null;
    const loc = nf.content.split("\n").length;

    try {
      await prisma.file.create({
        data: {
          projectId: ctx.projectId,
          path: `generated/${nf.path}`,
          filename,
          extension: ext,
          language: ctx.targetLanguage,
          status: "TRANSFORMED",
          loc,
          outputStorageKey: key,
        },
      });
    } catch (e: any) {
      if (e.message?.includes("Foreign key constraint")) {
        logger.warn("Project was deleted during pipeline — aborting", { projectId: ctx.projectId });
        return;
      }
      logger.warn("Failed to create File record for new file", { path: nf.path, error: e.message });
    }
  }

  // Upload scaffold files (build file, Dockerfile, README, additional) and create DB records
  const scaffoldFiles = [
    modulizerOutput.build_file,
    modulizerOutput.dockerfile,
    modulizerOutput.readme,
    ...(modulizerOutput.additional_files || []),
  ].filter(Boolean) as Array<{ filename: string; content: string }>;

  for (const sf of scaffoldFiles) {
    const key = `${ctx.tenantId}/${ctx.projectId}/output/${sf.filename}`;
    const buf = Buffer.from(sf.content, "utf-8");
    await uploadBuffer(key, buf, "text/plain");

    const ext = sf.filename.includes(".") ? "." + sf.filename.split(".").pop() : null;
    const loc = sf.content.split("\n").length;

    try {
      await prisma.file.create({
        data: {
          projectId: ctx.projectId,
          path: `scaffold/${sf.filename}`,
          filename: sf.filename,
          extension: ext,
          language: null,
          status: "TRANSFORMED",
          loc,
          outputStorageKey: key,
        },
      });
    } catch (e: any) {
      if (e.message?.includes("Foreign key constraint")) {
        logger.warn("Project was deleted during pipeline — aborting", { projectId: ctx.projectId });
        return;
      }
      logger.warn("Failed to create File record for scaffold file", { path: sf.filename, error: e.message });
    }
  }

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: {
        project_structure: modulizerOutput.project_structure,
        files_restructured: movedCount,
        new_files_created: newFiles.map((f) => f.path),
        scaffold_files: scaffoldFiles.map((f) => f.filename),
        file_mappings: fileMappings.map((m) => ({ from: m.original_path, to: m.new_path })),
        arch_style: ctx.archStyle,
      } as any,
      tokensUsed: result.usage.totalTokens,
      modelUsed: result.model,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "TRANSFORMING", progress: 88, message: `Project restructured: ${movedCount} files reorganized, ${newFiles.length + scaffoldFiles.length} files generated.` });
  logger.info("Modulizer agent completed", { projectId: ctx.projectId, movedFiles: movedCount, newFiles: newFiles.length, scaffoldFiles: scaffoldFiles.length });
}

async function stepReporting(
  ctx: PipelineContext,
  sourceFiles: Array<{ path: string; filename: string; language: string | null; loc: number }>,
): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "REPORTING", status: "RUNNING", startedAt },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "TRANSFORMING", progress: 90, message: "Generating transformation report..." });

  const totalLoc = sourceFiles.reduce((sum, f) => sum + f.loc, 0);
  const langBreakdown = sourceFiles.reduce((acc, f) => {
    const lang = f.language || "unknown";
    acc[lang] = (acc[lang] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  const result = await llmText(
    [
      { role: "system", content: REPORT_SYSTEM_PROMPT },
      {
        role: "user",
        content: `Generate a transformation report for this project:

Source Language: ${ctx.sourceLanguage}
Target Language: ${ctx.targetLanguage} ${ctx.targetVersion}
Framework: ${ctx.targetFramework || "N/A"}
Architecture: ${ctx.archStyle}
Total Files: ${sourceFiles.length}
Total LOC: ${totalLoc}
Language Breakdown: ${JSON.stringify(langBreakdown)}

Analysis Results:
${JSON.stringify(ctx.analysisOutput, null, 2)}

Compatibility Results:
${JSON.stringify(ctx.compatibilityOutput, null, 2)}

Files Transformed:
${sourceFiles.map((f) => `- ${f.path} (${f.language}, ${f.loc} LOC)`).join("\n")}

Total LLM tokens used: ${ctx.totalTokensUsed}`,
      },
    ],
    { maxTokens: 4096 }
  );

  accumulateUsage(ctx, result.usage);

  // Store the report
  const reportContent = result.content;

  // Upload report as a file
  const reportKey = `${ctx.tenantId}/${ctx.projectId}/output/TRANSFORMATION_REPORT.md`;
  await uploadBuffer(reportKey, Buffer.from(reportContent, "utf-8"), "text/markdown");

  // Create a File record so it appears in downloads and viewer
  try {
    await prisma.file.create({
      data: {
        projectId: ctx.projectId,
        path: "report/TRANSFORMATION_REPORT.md",
        filename: "TRANSFORMATION_REPORT.md",
        extension: ".md",
        language: "Markdown",
        status: "TRANSFORMED",
        loc: reportContent.split("\n").length,
        outputStorageKey: reportKey,
      },
    });
  } catch (e: any) {
    if (e.message?.includes("Foreign key constraint")) {
      logger.warn("Project was deleted during pipeline — aborting", { projectId: ctx.projectId });
      return;
    }
    logger.warn("Failed to create File record for report", { error: e.message });
  }

  // Create report records in DB
  await prisma.report.create({
    data: {
      projectId: ctx.projectId,
      type: "transformation_audit",
      title: "Transformation Audit Report",
      content: {
        generated_at: new Date().toISOString(),
        source_language: ctx.sourceLanguage,
        target_language: ctx.targetLanguage,
        total_files: sourceFiles.length,
        total_loc: totalLoc,
        total_tokens_used: ctx.totalTokensUsed,
        model_used: LLM_MODEL,
        report_markdown: reportContent,
      },
    },
  });

  await prisma.report.create({
    data: {
      projectId: ctx.projectId,
      type: "business_logic",
      title: "Business Logic Preservation Report",
      content: {
        generated_at: new Date().toISOString(),
        analysis: ctx.analysisOutput ?? {},
        compatibility: ctx.compatibilityOutput ?? {},
      } as any,
    },
  });

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: {
        reports_generated: ["transformation_audit", "business_logic"],
        report_key: reportKey,
        total_tokens: result.usage.totalTokens,
      } as any,
      tokensUsed: result.usage.totalTokens,
      modelUsed: result.model,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "TRANSFORMING", progress: 98, message: "Reports generated. Finalizing..." });
  logger.info("Reporting agent completed", { projectId: ctx.projectId, tokens: result.usage.totalTokens });
}

// ========================== DOCUMENTATION PIPELINE ==========================

interface DocPipelineContext {
  projectId: string;
  tenantId: string;
  io: SocketIOServer;
  /** "source" or "output" — which files to document */
  documentTarget: "source" | "output";
  totalTokensUsed: number;
}

/**
 * Run the documentation-only pipeline.
 * Generates per-file documentation + executive summary with UML diagrams.
 * Works on source files (before conversion) or output files (after conversion).
 */
export async function runDocumentationPipeline(
  projectId: string,
  io: SocketIOServer,
  documentTarget: "source" | "output" = "source",
): Promise<void> {
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) {
      logger.error("Documentation pipeline: project not found", { projectId });
      return;
    }

    const ctx: DocPipelineContext = {
      projectId,
      tenantId: project.tenantId,
      io,
      documentTarget,
      totalTokensUsed: 0,
    };

    await prisma.project.update({
      where: { id: projectId },
      data: { status: "DOCUMENTING" as any },
    });

    emitProjectStatus(io, projectId, {
      status: "DOCUMENTING",
      progress: 5,
      message: `Starting documentation generation for ${documentTarget} files...`,
    });

    logger.info("Documentation pipeline starting", { projectId, documentTarget });

    // Load files depending on target
    let files: Array<{ id: string; path: string; filename: string; language: string | null; loc: number; sourceStorageKey: string | null; outputStorageKey: string | null }>;

    if (documentTarget === "output") {
      files = await prisma.file.findMany({
        where: {
          projectId,
          status: "TRANSFORMED",
          outputStorageKey: { not: null },
          NOT: {
            OR: [
              { path: { startsWith: "docs/" } },
              { path: { startsWith: "scaffold/" } },
              { path: { startsWith: "report/" } },
            ],
          },
        },
      });
    } else {
      files = await prisma.file.findMany({
        where: {
          projectId,
          sourceStorageKey: { not: null },
          NOT: {
            OR: [
              { path: { startsWith: "docs/" } },
              { path: { startsWith: "scaffold/" } },
              { path: { startsWith: "generated/" } },
              { path: { startsWith: "report/" } },
            ],
          },
        },
      });
    }

    if (files.length === 0) {
      throw new Error(`No ${documentTarget} files found for documentation`);
    }

    // Read file contents
    const fileContents: Map<string, string> = new Map();
    for (const f of files) {
      const storageKey = documentTarget === "output" ? f.outputStorageKey : f.sourceStorageKey;
      if (storageKey) {
        try {
          const buf = await downloadBuffer(storageKey);
          fileContents.set(f.id, buf.toString("utf-8"));
        } catch {
          fileContents.set(f.id, `// [File could not be read: ${f.path}]`);
        }
      }
    }

    // Skip non-code files for per-file documentation
    const skipLangs = new Set(["JSON", "YAML", "XML", "Markdown", "Text", "HTML", "CSS", "SCSS"]);
    const codeFiles = files.filter((f) => !f.language || !skipLangs.has(f.language));

    // ===== Step 1: Per-file documentation =====
    await stepFileDocumentation(ctx, codeFiles, fileContents);

    // ===== Step 2: Executive summary with UML diagrams =====
    await stepProjectDocumentation(ctx, files, fileContents);

    // ===== Complete =====
    await prisma.project.update({
      where: { id: projectId },
      data: { status: "DOCUMENTED" as any },
    });

    emitProjectStatus(io, projectId, { status: "DOCUMENTED", progress: 100, message: "Documentation complete!" });
    logger.info("Documentation pipeline completed", {
      projectId,
      documentTarget,
      totalFiles: codeFiles.length,
      totalTokensUsed: ctx.totalTokensUsed,
    });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error("Documentation pipeline failed", { projectId, error: msg, stack: (err as Error).stack });

    await prisma.project.update({
      where: { id: projectId },
      data: { status: "FAILED" },
    }).catch(() => {});

    emitProjectStatus(io, projectId, { status: "FAILED", progress: 0, message: `Documentation failed: ${msg}` });
  }
}

async function stepFileDocumentation(
  ctx: DocPipelineContext,
  files: Array<{ id: string; path: string; filename: string; language: string | null; loc: number }>,
  fileContents: Map<string, string>,
): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "DOCUMENTATION" as any, status: "RUNNING", startedAt },
  });

  let totalTokens = 0;
  let docCount = 0;
  const totalFiles = files.length;

  for (const file of files) {
    docCount++;
    const pct = 5 + Math.round((docCount / totalFiles) * 60); // progress 5→65

    emitProjectStatus(ctx.io, ctx.projectId, {
      status: "DOCUMENTING",
      progress: pct,
      message: `Documenting file ${docCount}/${totalFiles}: ${file.filename}`,
    });

    const content = fileContents.get(file.id) || "";
    if (!content || content.length < 10) continue;

    // Build RAG context for richer documentation
    let ragSection = "";
    try {
      const ragCtx = await buildRAGContext(file.id, ctx.projectId, content);
      const ragStr = formatRAGContext(ragCtx, 10000);
      if (ragStr.trim().length > 0) {
        ragSection = `\n\n=== CODE INTELLIGENCE CONTEXT ===\n${ragStr}`;
      }
    } catch (err) {
      logger.debug("RAG context unavailable for documentation", { file: file.path });
    }

    try {
      // Use chunked documentation for large files
      const chunks = chunkSourceCode(content, MAX_INPUT_CHARS);
      let docContent: string;

      if (chunks.length === 1) {
        const result = await llmText(
          [
            { role: "system", content: getFileDocPrompt(file.language || "") },
            {
              role: "user",
              content: `Generate comprehensive documentation for this ${file.language || "source"} file:

File: ${file.path}
Language: ${file.language || "Unknown"}
Lines of Code: ${file.loc}
${ragSection}

\`\`\`${(file.language || "").toLowerCase()}
${chunks[0]}
\`\`\``,
            },
          ],
          { maxTokens: 16384 }
        );
        totalTokens += result.usage.totalTokens;
        ctx.totalTokensUsed += result.usage.totalTokens;
        docContent = result.content;
      } else {
        // Multi-pass: document each chunk, merge results
        logger.info("Large file — multi-pass documentation", { file: file.path, chunks: chunks.length });
        const docParts: string[] = [];

        for (let ci = 0; ci < chunks.length; ci++) {
          const chunkLabel = `part ${ci + 1}/${chunks.length}`;
          const result = await llmText(
            [
              { role: "system", content: getFileDocPrompt(file.language || "") },
              {
                role: "user",
                content: ci === 0
                  ? `Generate comprehensive documentation for this ${file.language || "source"} file. This is a LARGE file (${file.loc} LOC) being sent in ${chunks.length} parts. This is ${chunkLabel}. Document everything in this section:

File: ${file.path}
Language: ${file.language || "Unknown"}

\`\`\`${(file.language || "").toLowerCase()}
${chunks[ci]}
\`\`\``
                  : `Continue documenting the SAME file (${file.path}). This is ${chunkLabel}. Document the additional classes/functions/logic in this section. Do NOT repeat the file overview.

\`\`\`${(file.language || "").toLowerCase()}
${chunks[ci]}
\`\`\``,
              },
            ],
            { maxTokens: 16384 }
          );
          totalTokens += result.usage.totalTokens;
          ctx.totalTokensUsed += result.usage.totalTokens;
          docParts.push(result.content);
        }

        docContent = docParts.join("\n\n---\n\n");
      }
      const docPath = file.path.replace(/\.[^.]+$/, "") + ".doc.md";
      const docKey = `${ctx.tenantId}/${ctx.projectId}/docs/${ctx.documentTarget}/${docPath}`;

      await uploadBuffer(docKey, Buffer.from(docContent, "utf-8"), "text/markdown");

      // Create file record for the documentation
      try {
        await prisma.file.create({
          data: {
            projectId: ctx.projectId,
            path: `docs/${ctx.documentTarget}/${docPath}`,
            filename: file.filename.replace(/\.[^.]+$/, "") + ".doc.md",
            extension: ".md",
            language: "Markdown",
            status: "TRANSFORMED",
            loc: docContent.split("\n").length,
            outputStorageKey: docKey,
          },
        });
      } catch (e: any) {
        if (e.message?.includes("Foreign key constraint")) {
          logger.warn("Project was deleted during documentation — aborting", { projectId: ctx.projectId });
          break;
        }
        logger.warn("Failed to create doc file record", { path: docPath, error: e.message });
      }

      logger.info("File documented", { file: file.path, docPath });

    } catch (err) {
      logger.error("File documentation failed", { file: file.path, error: (err as Error).message });
    }
  }

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: {
        files_documented: docCount,
        document_target: ctx.documentTarget,
        total_tokens: totalTokens,
      } as any,
      tokensUsed: totalTokens,
      modelUsed: LLM_MODEL,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "DOCUMENTING", progress: 70, message: `${docCount} files documented. Generating executive summary...` });
  logger.info("File documentation completed", { projectId: ctx.projectId, filesDocumented: docCount, tokens: totalTokens });
}

async function stepProjectDocumentation(
  ctx: DocPipelineContext,
  files: Array<{ id: string; path: string; filename: string; language: string | null; loc: number }>,
  fileContents: Map<string, string>,
): Promise<void> {
  const startedAt = new Date();

  const run = await prisma.agentRun.create({
    data: { projectId: ctx.projectId, agentType: "DOCUMENTATION" as any, status: "RUNNING", startedAt },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "DOCUMENTING", progress: 75, message: "Generating executive summary with UML diagrams..." });

  const totalLoc = files.reduce((sum, f) => sum + f.loc, 0);
  const langBreakdown = files.reduce((acc, f) => {
    const lang = f.language || "unknown";
    acc[lang] = (acc[lang] || 0) + 1;
    return acc;
  }, {} as Record<string, number>);

  // Build a combined summary — use signatures + generous per-file content
  const fileSummary = files.map((f) => {
    const content = fileContents.get(f.id) || "";
    const signature = extractFileSignature(content, f.language);
    return `=== FILE: ${f.path} (${f.language || "unknown"}, ${f.loc} LOC) ===\nSIGNATURE:\n${signature}\n\nCODE:\n${truncateSource(content, MAX_FILE_SUMMARY_CHARS)}`;
  }).join("\n\n");

  const hasOOPFiles = files.some(f => f.language && OOP_LANGUAGES.has(f.language));

  const result = await llmText(
    [
      { role: "system", content: getProjectDocPrompt(hasOOPFiles) },
      {
        role: "user",
        content: `Generate comprehensive project documentation with UML diagrams for this codebase:

Total Files: ${files.length}
Total LOC: ${totalLoc}
Language Breakdown: ${JSON.stringify(langBreakdown)}
Document Target: ${ctx.documentTarget} files

Files and their structural signatures and code:

${truncateSource(fileSummary, MAX_COMBINED_SUMMARY_CHARS)}`,
      },
    ],
    { maxTokens: 16384 }
  );

  ctx.totalTokensUsed += result.usage.totalTokens;

  const docContent = result.content;
  const docKey = `${ctx.tenantId}/${ctx.projectId}/docs/${ctx.documentTarget}/EXECUTIVE_SUMMARY.md`;

  await uploadBuffer(docKey, Buffer.from(docContent, "utf-8"), "text/markdown");

  // Create file record
  try {
    await prisma.file.create({
      data: {
        projectId: ctx.projectId,
        path: `docs/${ctx.documentTarget}/EXECUTIVE_SUMMARY.md`,
        filename: "EXECUTIVE_SUMMARY.md",
        extension: ".md",
        language: "Markdown",
        status: "TRANSFORMED",
        loc: docContent.split("\n").length,
        outputStorageKey: docKey,
      },
    });
  } catch (e: any) {
    if (e.message?.includes("Foreign key constraint")) {
      logger.warn("Project was deleted during documentation — aborting", { projectId: ctx.projectId });
      return;
    }
    logger.warn("Failed to create executive summary file record", { error: e.message });
  }

  // Create report records in DB
  await prisma.report.create({
    data: {
      projectId: ctx.projectId,
      type: "documentation",
      title: `Project Documentation (${ctx.documentTarget})`,
      content: {
        generated_at: new Date().toISOString(),
        document_target: ctx.documentTarget,
        total_files: files.length,
        total_loc: totalLoc,
        total_tokens_used: ctx.totalTokensUsed,
        model_used: LLM_MODEL,
        report_markdown: docContent,
      },
    },
  });

  const completedAt = new Date();
  await prisma.agentRun.update({
    where: { id: run.id },
    data: {
      status: "COMPLETED",
      completedAt,
      durationMs: completedAt.getTime() - startedAt.getTime(),
      output: {
        report_type: "executive_summary",
        document_target: ctx.documentTarget,
        doc_key: docKey,
        total_tokens: result.usage.totalTokens,
      } as any,
      tokensUsed: result.usage.totalTokens,
      modelUsed: result.model,
    },
  });

  emitProjectStatus(ctx.io, ctx.projectId, { status: "DOCUMENTING", progress: 95, message: "Executive summary generated. Finalizing..." });
  logger.info("Project documentation completed", { projectId: ctx.projectId, tokens: result.usage.totalTokens });
}

// ========================== RECOMMENDATION ENGINE ==========================

interface Recommendation {
  id: string;
  type: "convert" | "upgrade" | "document";
  title: string;
  description: string;
  targetLanguage?: string;
  targetVersion?: string;
  targetFramework?: string;
  priority: "high" | "medium" | "low";
  effort: string;
}

function generateRecommendations(
  sourceLanguage: string,
  _detectedLanguages: Record<string, number>,
  analysisOutput: Record<string, unknown>,
): Recommendation[] {
  const recommendations: Recommendation[] = [];
  const complexity = (analysisOutput.complexity_score as number) || 5;
  const detectedVersion = (analysisOutput.detected_version as string) || "";
  const upgradeOpps = (analysisOutput.upgrade_opportunities as Array<Record<string, string>>) || [];

  // LLM-suggested upgrade opportunities
  for (const opp of upgradeOpps) {
    const toVersion = opp.to_version || "";
    recommendations.push({
      id: `upgrade-${toVersion.replace(/\s+/g, "-").toLowerCase()}`,
      type: "upgrade",
      title: `Upgrade to ${toVersion}`,
      description: opp.reason || `Upgrade from ${opp.from_version} to ${toVersion}`,
      targetLanguage: sourceLanguage,
      targetVersion: toVersion.replace(/[^0-9.]/g, ""),
      targetFramework: opp.framework || "",
      priority: "high",
      effort: opp.effort || "MEDIUM",
    });
  }

  // Deterministic upgrade suggestions if LLM didn't provide any
  if (recommendations.filter(r => r.type === "upgrade").length === 0) {
    if (sourceLanguage === "Java" && (!detectedVersion || parseInt(detectedVersion) < 17)) {
      recommendations.push({
        id: "upgrade-java-21",
        type: "upgrade",
        title: "Upgrade to Java 21",
        description: `Modernize your Java ${detectedVersion || ""} codebase with records, sealed classes, pattern matching, virtual threads, and Spring Boot 3.`,
        targetLanguage: "Java",
        targetVersion: "21",
        targetFramework: "Spring Boot",
        priority: "high",
        effort: "MEDIUM",
      });
    }
    if (sourceLanguage === "Python" && detectedVersion.startsWith("2")) {
      recommendations.push({
        id: "upgrade-python-312",
        type: "upgrade",
        title: "Upgrade to Python 3.12",
        description: "Modernize Python 2 code with type hints, f-strings, async/await, match/case, and modern frameworks.",
        targetLanguage: "Python",
        targetVersion: "3.12",
        targetFramework: "FastAPI",
        priority: "high",
        effort: "HIGH",
      });
    }
    if (sourceLanguage === "C#" && (detectedVersion.includes("Framework") || detectedVersion.includes("4."))) {
      recommendations.push({
        id: "upgrade-dotnet-8",
        type: "upgrade",
        title: "Upgrade to .NET 8",
        description: "Migrate from .NET Framework to cross-platform .NET 8 with improved performance and modern APIs.",
        targetLanguage: "C#",
        targetVersion: "8",
        targetFramework: ".NET",
        priority: "high",
        effort: "HIGH",
      });
    }
  }

  // Convert recommendations — suggest target languages different from source
  const convertTargets = [
    { lang: "Java", version: "21", framework: "Spring Boot", label: "Java 21 (Spring Boot)" },
    { lang: "Python", version: "3.12", framework: "FastAPI", label: "Python 3.12 (FastAPI)" },
    { lang: "C#", version: "8", framework: ".NET", label: "C# (.NET 8)" },
    { lang: "TypeScript", version: "5", framework: "Express", label: "TypeScript (Express)" },
    { lang: "Go", version: "1.22", framework: "", label: "Go 1.22" },
    { lang: "Kotlin", version: "1.9", framework: "Spring Boot", label: "Kotlin (Spring Boot)" },
  ];

  for (const target of convertTargets) {
    if (target.lang.toLowerCase() === sourceLanguage.toLowerCase()) continue;
    recommendations.push({
      id: `convert-${target.lang.toLowerCase()}`,
      type: "convert",
      title: `Convert to ${target.label}`,
      description: `Transform your ${sourceLanguage} codebase to ${target.label}.`,
      targetLanguage: target.lang,
      targetVersion: target.version,
      targetFramework: target.framework,
      priority: "medium",
      effort: complexity > 7 ? "VERY_HIGH" : complexity > 4 ? "HIGH" : "MEDIUM",
    });
  }

  // Always recommend documentation
  recommendations.push({
    id: "document-source",
    type: "document",
    title: "Generate Documentation",
    description: "Generate comprehensive documentation with per-file analysis, UML diagrams, and executive summary.",
    priority: "low",
    effort: "LOW",
  });

  return recommendations;
}

// ========================== ANALYSIS-ONLY PIPELINE ==========================

/**
 * Run analysis-only pipeline after upload.
 * Analyzes source code, generates recommendations, sets status to ANALYZED.
 * The user then picks an action (convert, upgrade, document) from the UI.
 */
export async function runAnalysisPipeline(projectId: string, io: SocketIOServer): Promise<void> {
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) {
      logger.error("Analysis pipeline: project not found", { projectId });
      return;
    }

    const ctx: PipelineContext = {
      projectId,
      tenantId: project.tenantId,
      io,
      sourceLanguage: project.sourceLanguage || "Unknown",
      targetLanguage: "",
      targetVersion: "",
      targetFramework: "",
      archStyle: "monolith",
      analysisOutput: null,
      compatibilityOutput: null,
      totalTokensUsed: 0,
    };

    logger.info("Analysis pipeline starting", { projectId, sourceLanguage: ctx.sourceLanguage });

    const sourceFiles = await prisma.file.findMany({
      where: { projectId },
    });

    if (sourceFiles.length === 0) {
      throw new Error("No source files found for analysis");
    }

    // Read source contents from MinIO
    const fileContents: Map<string, string> = new Map();
    for (const f of sourceFiles) {
      if (f.sourceStorageKey) {
        try {
          const buf = await downloadBuffer(f.sourceStorageKey);
          fileContents.set(f.id, buf.toString("utf-8"));
        } catch {
          fileContents.set(f.id, `// [File could not be read: ${f.path}]`);
        }
      }
    }

    const sourceSummary = sourceFiles.map((f) => {
      const content = fileContents.get(f.id) || "";
      return `=== FILE: ${f.path} (${f.language || "unknown"}, ${f.loc} LOC) ===\n${truncateSource(content, MAX_FILE_SUMMARY_CHARS)}`;
    }).join("\n\n");

    // Run analysis agent
    await stepAnalysis(ctx, sourceSummary);

    // Generate recommendations from analysis output
    const recommendations = generateRecommendations(
      ctx.sourceLanguage,
      (project.detectedLanguages as Record<string, number>) || {},
      ctx.analysisOutput || {},
    );

    // Update project with recommendations and ANALYZED status
    await prisma.project.update({
      where: { id: projectId },
      data: {
        status: "ANALYZED" as any,
        recommendations,
      } as any,
    });

    emitProjectStatus(io, projectId, {
      status: "ANALYZED",
      progress: 100,
      message: "Analysis complete! Review recommendations and choose your next action.",
    });

    logger.info("Analysis pipeline completed", {
      projectId,
      recommendations: recommendations.length,
      totalTokensUsed: ctx.totalTokensUsed,
    });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error("Analysis pipeline failed", { projectId, error: msg, stack: (err as Error).stack });



    await prisma.project.update({
      where: { id: projectId },
      data: { status: "FAILED" },
    }).catch(() => {});

    emitProjectStatus(io, projectId, { status: "FAILED", progress: 0, message: `Analysis failed: ${msg}` });
  }
}

// ========================== CONVERSION PIPELINE (POST-ANALYSIS) ==========================

/**
 * Run conversion pipeline starting from compatibility check.
 * Assumes analysis has already been run. Recovers analysis data from DB.
 * Flow: Compatibility → Review Gate → (pause for approval)
 * After approval: resumePipelineAfterReview() handles Convertor → Modulizer → Reporting
 */
export async function runConversionPipeline(projectId: string, io: SocketIOServer): Promise<void> {
  try {
    const project = await prisma.project.findUnique({ where: { id: projectId } });
    if (!project) {
      logger.error("Conversion pipeline: project not found", { projectId });
      return;
    }

    const ctx: PipelineContext = {
      projectId,
      tenantId: project.tenantId,
      io,
      sourceLanguage: project.sourceLanguage || "Unknown",
      targetLanguage: project.targetLanguage || "Java",
      targetVersion: project.targetVersion || "",
      targetFramework: project.targetFramework || "",
      archStyle: project.archStyle || "monolith",
      analysisOutput: null,
      compatibilityOutput: null,
      totalTokensUsed: 0,
    };

    // Recover analysis output from the previous analysis run
    const analysisRun = await prisma.agentRun.findFirst({
      where: { projectId, agentType: "ANALYSIS", status: "COMPLETED" },
      orderBy: { createdAt: "desc" },
    });
    if (analysisRun?.output) {
      ctx.analysisOutput = analysisRun.output as Record<string, unknown>;
    }

    logger.info("Conversion pipeline starting (post-analysis)", {
      projectId,
      sourceLanguage: ctx.sourceLanguage,
      targetLanguage: ctx.targetLanguage,
      hasAnalysis: !!ctx.analysisOutput,
    });

    const sourceFiles = await prisma.file.findMany({
      where: { projectId, status: "PARSED" },
    });

    if (sourceFiles.length === 0) {
      throw new Error("No parsed source files found");
    }

    // Read source contents
    const fileContents: Map<string, string> = new Map();
    for (const f of sourceFiles) {
      if (f.sourceStorageKey) {
        try {
          const buf = await downloadBuffer(f.sourceStorageKey);
          fileContents.set(f.id, buf.toString("utf-8"));
        } catch {
          fileContents.set(f.id, `// [File could not be read: ${f.path}]`);
        }
      }
    }

    const sourceSummary = sourceFiles.map((f) => {
      const content = fileContents.get(f.id) || "";
      return `=== FILE: ${f.path} (${f.language || "unknown"}, ${f.loc} LOC) ===\n${truncateSource(content, MAX_FILE_SUMMARY_CHARS)}`;
    }).join("\n\n");

    // If no analysis exists (edge case), run it first
    if (!ctx.analysisOutput) {
      logger.warn("No analysis found, running analysis first", { projectId });
      await stepAnalysis(ctx, sourceSummary);
    }

    // Compatibility check (requires target language)
    await stepCompatibility(ctx, sourceSummary);

    // Review gate — pause for human approval
    await stepReviewGate(ctx);

    logger.info("Conversion pipeline paused at review gate, waiting for approval", { projectId });

  } catch (err) {
    const msg = (err as Error).message;
    logger.error("Conversion pipeline failed", { projectId, error: msg, stack: (err as Error).stack });

    await prisma.project.update({
      where: { id: projectId },
      data: { status: "FAILED" },
    }).catch(() => {});

    emitProjectStatus(io, projectId, { status: "FAILED", progress: 0, message: `Pipeline failed: ${msg}` });
  }
}
