import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma.js";
import { getPresignedUrl, downloadBuffer } from "../lib/storage.js";
import { createHttpError } from "../middleware/error-handler.js";

export const fileRouter = Router();

// List files for a project
fileRouter.get("/project/:projectId", async (req: Request, res: Response) => {
  const { page = "1", limit = "50", status, language } = req.query;
  const skip = (parseInt(page as string, 10) - 1) * parseInt(limit as string, 10);
  const take = parseInt(limit as string, 10);

  // Verify project access
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const where: Record<string, unknown> = {
    projectId: req.params.projectId,
    // Exclude generated artifacts — only show original source files
    NOT: {
      OR: [
        { path: { startsWith: "docs/" } },
        { path: { startsWith: "scaffold/" } },
        { path: { startsWith: "generated/" } },
        { path: { startsWith: "report/" } },
      ],
    },
  };
  if (status) where.status = status;
  if (language) where.language = language;

  const [files, total] = await Promise.all([
    prisma.file.findMany({ where, skip, take, orderBy: { path: "asc" } }),
    prisma.file.count({ where }),
  ]);

  res.json({ files, total, page: parseInt(page as string, 10), limit: take });
});

// Get single file details
fileRouter.get("/:id", async (req: Request, res: Response) => {
  const file = await prisma.file.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!file || file.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "File not found");
  }

  res.json({ file });
});

// Get presigned URL for source file
fileRouter.get("/:id/source", async (req: Request, res: Response) => {
  const file = await prisma.file.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!file || file.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "File not found");
  }

  if (!file.sourceStorageKey) throw createHttpError(404, "Source file not available");

  const url = await getPresignedUrl(file.sourceStorageKey);
  res.json({ url });
});

// Get presigned URL for output file
fileRouter.get("/:id/output", async (req: Request, res: Response) => {
  const file = await prisma.file.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!file || file.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "File not found");
  }

  if (!file.outputStorageKey) throw createHttpError(404, "Output file not available");

  const url = await getPresignedUrl(file.outputStorageKey);
  res.json({ url });
});

// Get language breakdown for a project
fileRouter.get("/project/:projectId/languages", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const languages = await prisma.file.groupBy({
    by: ["language"],
    where: { projectId: req.params.projectId, language: { not: null } },
    _count: { id: true },
    _sum: { loc: true },
  });

  res.json({ languages });
});

// Get source file content directly
fileRouter.get("/:id/source/content", async (req: Request, res: Response) => {
  const file = await prisma.file.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!file || file.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "File not found");
  }
  if (!file.sourceStorageKey) throw createHttpError(404, "Source file not available");

  const buf = await downloadBuffer(file.sourceStorageKey);
  res.json({ content: buf.toString("utf-8"), path: file.path, language: file.language });
});

// Get output file content directly
fileRouter.get("/:id/output/content", async (req: Request, res: Response) => {
  const file = await prisma.file.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!file || file.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "File not found");
  }
  if (!file.outputStorageKey) throw createHttpError(404, "Output file not available");

  const buf = await downloadBuffer(file.outputStorageKey);
  const outputPath = file.outputStorageKey.split("/output/").pop() || file.path;
  res.json({ content: buf.toString("utf-8"), path: outputPath, language: file.language });
});

// List all output files for a project (including scaffold files from MinIO storage keys)
fileRouter.get("/project/:projectId/outputs", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const files = await prisma.file.findMany({
    where: {
      projectId: req.params.projectId,
      outputStorageKey: { not: null },
      NOT: { path: { startsWith: "docs/" } },
    },
    orderBy: { path: "asc" },
    select: { id: true, path: true, filename: true, language: true, loc: true, status: true, outputStorageKey: true },
  });

  const outputFiles = files.map((f) => ({
    id: f.id,
    originalPath: f.path,
    outputPath: f.outputStorageKey?.split("/output/").pop() || f.path,
    language: f.language,
    loc: f.loc,
    status: f.status,
  }));

  res.json({ files: outputFiles, total: outputFiles.length });
});

// List documentation files for a project
fileRouter.get("/project/:projectId/docs", async (req: Request, res: Response) => {
  const { target = "source" } = req.query;

  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const pathPrefix = `docs/${target}/`;

  const files = await prisma.file.findMany({
    where: { projectId: req.params.projectId, path: { startsWith: pathPrefix } },
    orderBy: { path: "asc" },
    select: { id: true, path: true, filename: true, language: true, loc: true, status: true, outputStorageKey: true },
  });

  const docFiles = files.map((f) => ({
    id: f.id,
    path: f.path.replace(pathPrefix, ""),
    filename: f.filename,
    language: f.language,
    loc: f.loc,
    isExecutiveSummary: f.filename === "EXECUTIVE_SUMMARY.md",
  }));

  res.json({ files: docFiles, total: docFiles.length });
});

// Get documentation file content by ID
fileRouter.get("/:id/doc/content", async (req: Request, res: Response) => {
  const file = await prisma.file.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!file || file.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "File not found");
  }
  if (!file.outputStorageKey) throw createHttpError(404, "Documentation file not available");

  const buf = await downloadBuffer(file.outputStorageKey);
  res.json({ content: buf.toString("utf-8"), path: file.path, filename: file.filename });
});
