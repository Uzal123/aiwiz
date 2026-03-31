import { Router, Request, Response, NextFunction } from "express";
import multer from "multer";
import { z } from "zod";
import { v4 as uuidv4 } from "uuid";
import path from "path";
import AdmZip from "adm-zip";
import archiver from "archiver";
import { prisma } from "../lib/prisma.js";
import { uploadBuffer, downloadBuffer } from "../lib/storage.js";
import { publishEvent, TOPICS } from "../lib/kafka.js";
import { createHttpError } from "../middleware/error-handler.js";
import { runAnalysisPipeline } from "../lib/pipeline.js";
import { indexProject } from "../lib/code-intel.js";
import { logger } from "../lib/logger.js";

// Wrap async route handlers so thrown errors reach Express error middleware
const asyncHandler = (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) => fn(req, res, next).catch(next);

export const projectRouter = Router();

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 2 * 1024 * 1024 * 1024 }, // 2GB
});

const createProjectSchema = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(2000).optional(),
  sourceType: z.enum(["upload", "github", "gitlab", "bitbucket", "azure_devops"]),
  sourceUrl: z.string().url().optional().or(z.literal("")),
  sourceBranch: z.string().optional(),
  targetLanguage: z.string().optional(),
  targetVersion: z.string().optional(),
  targetFramework: z.string().optional(),
  archStyle: z.enum(["monolith", "microservices", "serverless"]).optional(),
});

const updateProjectSchema = z.object({
  name: z.string().min(1).max(255).optional(),
  description: z.string().max(2000).optional(),
  targetLanguage: z.string().optional(),
  targetVersion: z.string().optional(),
  targetFramework: z.string().optional(),
  archStyle: z.enum(["monolith", "microservices", "serverless"]).optional(),
});

// List projects for current user's tenant
projectRouter.get("/", asyncHandler(async (req: Request, res: Response) => {
  const { page = "1", limit = "20", status } = req.query;
  const skip = (parseInt(page as string, 10) - 1) * parseInt(limit as string, 10);
  const take = parseInt(limit as string, 10);

  const where: Record<string, unknown> = { tenantId: req.user!.tenantId };
  if (status) where.status = status;

  const [projects, total] = await Promise.all([
    prisma.project.findMany({ where, skip, take, orderBy: { createdAt: "desc" } }),
    prisma.project.count({ where }),
  ]);

  res.json({ projects, total, page: parseInt(page as string, 10), limit: take });
}));

// Get single project with summary
projectRouter.get("/:id", asyncHandler(async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.id, tenantId: req.user!.tenantId },
    include: {
      _count: { select: { files: true, agentRuns: true, reviewGates: true, reports: true } },
    },
  });

  if (!project) throw createHttpError(404, "Project not found");

  res.json({ project });
}));

// Create project
projectRouter.post("/", asyncHandler(async (req: Request, res: Response) => {
  const parsed = createProjectSchema.safeParse(req.body);
  if (!parsed.success) throw createHttpError(400, "Validation failed", parsed.error.flatten());

  const project = await prisma.project.create({
    data: {
      ...parsed.data,
      ownerId: req.user!.id,
      tenantId: req.user!.tenantId,
    },
  });

  logger.info("Project created", { projectId: project.id, name: project.name });
  res.status(201).json({ project });
}));

// Update project config
projectRouter.patch("/:id", asyncHandler(async (req: Request, res: Response) => {
  const parsed = updateProjectSchema.safeParse(req.body);
  if (!parsed.success) throw createHttpError(400, "Validation failed", parsed.error.flatten());

  const project = await prisma.project.updateMany({
    where: { id: req.params.id, tenantId: req.user!.tenantId },
    data: parsed.data,
  });

  if (project.count === 0) throw createHttpError(404, "Project not found");

  const updated = await prisma.project.findUnique({ where: { id: req.params.id } });
  res.json({ project: updated });
}));

// Language detection by file extension
const EXTENSION_LANG_MAP: Record<string, string> = {
  ".cbl": "COBOL", ".cob": "COBOL", ".cpy": "COBOL",
  ".java": "Java", ".kt": "Kotlin", ".kts": "Kotlin",
  ".py": "Python", ".pyw": "Python",
  ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript",
  ".ts": "TypeScript", ".tsx": "TypeScript",
  ".cs": "C#", ".vb": "VB.NET", ".bas": "VB6", ".frm": "VB6", ".cls": "VB6",
  ".sql": "SQL", ".pls": "PL/SQL", ".pkb": "PL/SQL", ".pks": "PL/SQL",
  ".php": "PHP",
  ".c": "C", ".h": "C", ".cpp": "C++", ".cc": "C++", ".hpp": "C++",
  ".go": "Go",
  ".rs": "Rust",
  ".rb": "Ruby",
  ".swift": "Swift",
  ".r": "R",
  ".scala": "Scala",
  ".pl": "Perl", ".pm": "Perl",
  ".sh": "Shell", ".bash": "Shell",
  ".xml": "XML", ".xsl": "XML",
  ".json": "JSON", ".yaml": "YAML", ".yml": "YAML",
  ".html": "HTML", ".htm": "HTML", ".css": "CSS", ".scss": "SCSS",
  ".md": "Markdown", ".txt": "Text",
  ".rpg": "RPG", ".rpgle": "RPG",
  ".cfc": "ColdFusion", ".cfm": "ColdFusion",
  ".asp": "Classic ASP",
  ".pas": "Delphi", ".dfm": "Delphi",
};

const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".idea", ".vscode", "dist", "build", "target", ".gradle"]);

function shouldSkipPath(filePath: string): boolean {
  const parts = filePath.split("/");
  return parts.some((p) => SKIP_DIRS.has(p) || p.startsWith("."));
}

function countLines(content: Buffer): number {
  let count = 0;
  for (let i = 0; i < content.length; i++) {
    if (content[i] === 0x0a) count++;
  }
  return count > 0 ? count : (content.length > 0 ? 1 : 0);
}

// Upload source archive
projectRouter.post("/:id/upload", upload.single("file"), asyncHandler(async (req: Request, res: Response) => {
  if (!req.file) throw createHttpError(400, "No file uploaded");

  const project = await prisma.project.findFirst({
    where: { id: req.params.id, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const storageKey = `${project.tenantId}/${project.id}/source/${uuidv4()}-${req.file.originalname}`;
  await uploadBuffer(storageKey, req.file.buffer, req.file.mimetype);

  // Extract zip and process files inline
  const zip = new AdmZip(req.file.buffer);
  const entries = zip.getEntries();

  const fileRecords: Array<{
    projectId: string;
    path: string;
    filename: string;
    extension: string | null;
    language: string | null;
    loc: number;
    sourceStorageKey: string;
    status: "PARSED";
  }> = [];

  let totalLoc = 0;
  const languageCounts: Record<string, number> = {};

  for (const entry of entries) {
    if (entry.isDirectory) continue;

    let entryPath = entry.entryName;
    // Strip leading directory if all files share a common root
    const slashIdx = entryPath.indexOf("/");
    if (slashIdx > 0) {
      // keep as-is, just normalize
      entryPath = entryPath.replace(/\\/g, "/");
    }

    if (shouldSkipPath(entryPath)) continue;

    const ext = path.extname(entry.entryName).toLowerCase();
    const lang = EXTENSION_LANG_MAP[ext] || null;
    const content = entry.getData();
    const loc = countLines(content);

    // Upload individual file to storage
    const fileKey = `${project.tenantId}/${project.id}/files/${entryPath}`;
    await uploadBuffer(fileKey, content, "application/octet-stream");

    totalLoc += loc;
    if (lang) languageCounts[lang] = (languageCounts[lang] || 0) + 1;

    fileRecords.push({
      projectId: project.id,
      path: entryPath,
      filename: path.basename(entry.entryName),
      extension: ext || null,
      language: lang,
      loc,
      sourceStorageKey: fileKey,
      status: "PARSED",
    });
  }

  // Detect primary source language (most common)
  const sortedLangs = Object.entries(languageCounts).sort((a, b) => b[1] - a[1]);
  const sourceLanguage = sortedLangs.length > 0 ? sortedLangs[0][0] : null;

  // Batch create file records
  if (fileRecords.length > 0) {
    await prisma.file.createMany({ data: fileRecords, skipDuplicates: true });
  }

  // Update project with stats — start with parsing (code intelligence indexing)
  await prisma.project.update({
    where: { id: project.id },
    data: {
      sourceStoragePath: storageKey,
      sourceLanguage,
      detectedLanguages: languageCounts,
      totalFiles: fileRecords.length,
      parsedFiles: fileRecords.length,
      totalLoc: totalLoc,
      status: "PARSING" as any,
    },
  });

  // Publish parse result to Kafka (non-blocking)
  await publishEvent(TOPICS.PARSE_RESULT, project.id, {
    projectId: project.id,
    storageKey,
    totalFiles: fileRecords.length,
    totalLoc,
    sourceLanguage,
    detectedLanguages: languageCounts,
  });

  logger.info("Source uploaded and parsed", {
    projectId: project.id,
    totalFiles: fileRecords.length,
    totalLoc,
    sourceLanguage,
  });

  res.json({
    message: "Upload and parsing complete",
    storageKey,
    totalFiles: fileRecords.length,
    totalLoc,
    sourceLanguage,
  });

  // Launch code intelligence indexing → then analysis pipeline in the background
  const io = req.app.get("io");
  if (io) {
    indexProject(project.id, io)
      .then(() => runAnalysisPipeline(project.id, io))
      .catch((err) =>
        logger.error("Pipeline failed", { projectId: project.id, error: (err as Error).message })
      );
  }
}));

// Download transformed project as ZIP
projectRouter.get("/:id/download", asyncHandler(async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.id, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");
  if (!["COMPLETED", "DOCUMENTED"].includes(project.status)) throw createHttpError(400, "Project transformation not yet complete");

  const files = await prisma.file.findMany({
    where: { projectId: project.id, outputStorageKey: { not: null } },
  });

  if (files.length === 0) throw createHttpError(404, "No transformed files available");

  const safeName = project.name.replace(/[^a-zA-Z0-9_-]/g, "_");
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="${safeName}-transformed.zip"`);

  const archive = archiver("zip", { zlib: { level: 6 } });
  archive.pipe(res);

  for (const file of files) {
    try {
      const buf = await downloadBuffer(file.outputStorageKey!);
      // Derive output filename from output storage key (last segments after /output/)
      const outputPath = file.outputStorageKey!.split("/output/").pop() || file.path;
      archive.append(buf, { name: outputPath });
    } catch (err) {
      logger.warn("Failed to download output file", { fileId: file.id, key: file.outputStorageKey });
    }
  }

  await archive.finalize();
}));

// Delete project
projectRouter.delete("/:id", asyncHandler(async (req: Request, res: Response) => {
  const result = await prisma.project.deleteMany({
    where: { id: req.params.id, tenantId: req.user!.tenantId },
  });

  if (result.count === 0) throw createHttpError(404, "Project not found");

  logger.info("Project deleted", { projectId: req.params.id });
  res.json({ message: "Project deleted" });
}));
