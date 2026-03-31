import { Router, Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publishEvent, TOPICS } from "../lib/kafka.js";
import { createHttpError } from "../middleware/error-handler.js";
import { logger } from "../lib/logger.js";
import { listObjects, downloadBuffer } from "../lib/storage.js";

export const transformRouter = Router();

const startTransformSchema = z.object({
  targetLanguage: z.string().min(1),
  targetVersion: z.string().optional(),
  targetFramework: z.string().optional(),
  archStyle: z.enum(["monolith", "microservices", "serverless"]).default("monolith"),
});

const documentSchema = z.object({
  documentTarget: z.enum(["source", "output"]).default("source"),
});

// Start transformation pipeline
transformRouter.post("/:projectId/start", async (req: Request, res: Response) => {
  const parsed = startTransformSchema.safeParse(req.body);
  if (!parsed.success) throw createHttpError(400, "Validation failed", parsed.error.flatten());

  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  if (!["CREATED", "COMPLETED", "FAILED"].includes(project.status)) {
    throw createHttpError(409, `Cannot start transformation: project is ${project.status}`);
  }

  // Update project with target config
  await prisma.project.update({
    where: { id: project.id },
    data: {
      ...parsed.data,
      status: "PARSING",
    },
  });

  // Publish orchestration start event
  await publishEvent(TOPICS.PARSE_JOB, project.id, {
    type: "START_PIPELINE",
    projectId: project.id,
    config: parsed.data,
  });

  logger.info("Transformation started", { projectId: project.id, target: parsed.data });

  res.json({ message: "Transformation pipeline started", projectId: project.id });
});

// Generate documentation for a project (without conversion)
transformRouter.post("/:projectId/document", async (req: Request, res: Response) => {
  const parsed = documentSchema.safeParse(req.body);
  if (!parsed.success) throw createHttpError(400, "Validation failed", parsed.error.flatten());

  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  if (!["CREATED", "ANALYZED", "COMPLETED", "DOCUMENTED", "FAILED"].includes(project.status)) {
    throw createHttpError(409, `Cannot document: project is ${project.status}`);
  }

  // Check if the project has files to document
  const fileCount = await prisma.file.count({
    where: {
      projectId: project.id,
      ...(parsed.data.documentTarget === "output"
        ? { status: "TRANSFORMED", outputStorageKey: { not: null } }
        : { sourceStorageKey: { not: null } }),
    },
  });

  if (fileCount === 0) {
    throw createHttpError(400, `No ${parsed.data.documentTarget} files available to document. ${parsed.data.documentTarget === "output" ? "Run transformation first." : "Upload source files first."}`);
  }

  const { runDocumentationPipeline } = await import("../lib/pipeline.js");
  const io = req.app.get("io");
  if (io) {
    runDocumentationPipeline(project.id, io, parsed.data.documentTarget).catch((err: Error) =>
      logger.error("Documentation pipeline failed", { projectId: project.id, error: err.message })
    );
  }

  logger.info("Documentation started", { projectId: project.id, documentTarget: parsed.data.documentTarget });
  res.json({ message: "Documentation pipeline started", projectId: project.id, documentTarget: parsed.data.documentTarget });
});

// Convert/upgrade a project (analysis should already be done)
transformRouter.post("/:projectId/convert", async (req: Request, res: Response) => {
  const parsed = startTransformSchema.safeParse(req.body);
  if (!parsed.success) throw createHttpError(400, "Validation failed", parsed.error.flatten());

  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  if (!["ANALYZED", "COMPLETED", "DOCUMENTED", "FAILED"].includes(project.status)) {
    throw createHttpError(409, `Cannot convert: project is ${project.status}. Analysis must complete first.`);
  }

  // Check there are source files
  const fileCount = await prisma.file.count({
    where: { projectId: project.id, sourceStorageKey: { not: null } },
  });
  if (fileCount === 0) {
    throw createHttpError(400, "No source files uploaded. Upload source files first.");
  }

  // Clean up previous conversion runs (keep analysis)
  await prisma.agentRun.deleteMany({ where: { projectId: project.id, agentType: { in: ["COMPATIBILITY", "CONVERTOR", "MODULIZER", "REPORTING"] } } });
  await prisma.reviewGate.deleteMany({ where: { projectId: project.id } });

  // Reset file statuses to PARSED for source files
  await prisma.file.updateMany({
    where: { projectId: project.id, sourceStorageKey: { not: null }, status: { in: ["FAILED", "TRANSFORMED"] } },
    data: { status: "PARSED", outputStorageKey: null, errorMessage: null },
  });

  // Update project with target config
  await prisma.project.update({
    where: { id: project.id },
    data: {
      ...parsed.data,
      status: "ANALYZING" as any,
      transformedLoc: 0,
      completedAt: null,
    },
  });

  // Start conversion pipeline (skips analysis, goes to compatibility)
  const { runConversionPipeline } = await import("../lib/pipeline.js");
  const io = req.app.get("io");
  if (io) {
    runConversionPipeline(project.id, io).catch((err: Error) =>
      logger.error("Convert pipeline failed", { projectId: project.id, error: err.message })
    );
  }

  logger.info("Conversion started from project details", { projectId: project.id, target: parsed.data });
  res.json({ message: "Conversion pipeline started", projectId: project.id });
});

// Get transformation status
transformRouter.get("/:projectId/status", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
    select: {
      id: true,
      status: true,
      totalFiles: true,
      parsedFiles: true,
      totalLoc: true,
      transformedLoc: true,
    },
  });
  if (!project) throw createHttpError(404, "Project not found");

  // Get agent run summaries
  const agentRuns = await prisma.agentRun.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "asc" },
    take: 20,
    select: {
      id: true,
      agentType: true,
      status: true,
      startedAt: true,
      completedAt: true,
      durationMs: true,
      tokensUsed: true,
      modelUsed: true,
      output: true,
      errorMessage: true,
    },
  });

  // Get failed files with error messages
  const failedFiles = await prisma.file.findMany({
    where: { projectId: project.id, status: "FAILED" },
    select: { id: true, path: true, errorMessage: true },
  });

  // Get review gates
  const reviewGates = await prisma.reviewGate.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "desc" },
    select: { id: true, stage: true, status: true, summary: true, feedback: true, resolvedAt: true, createdAt: true },
  });

  res.json({ project, agentRuns, failedFiles, reviewGates });
});

// Get transformation logs
transformRouter.get("/:projectId/logs", async (req: Request, res: Response) => {
  const { level, step, limit = "100" } = req.query;

  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const where: Record<string, unknown> = { projectId: project.id };
  if (level) where.level = level;
  if (step) where.step = step;

  const logs = await prisma.transformationLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: parseInt(limit as string, 10),
  });

  res.json({ logs });
});

// Retry a failed pipeline
transformRouter.post("/:projectId/retry", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");
  if (project.status !== "FAILED") throw createHttpError(409, `Cannot retry: project is ${project.status}`);

  // Clean up previous failed runs
  await prisma.agentRun.deleteMany({ where: { projectId: project.id } });
  await prisma.reviewGate.deleteMany({ where: { projectId: project.id } });
  await prisma.report.deleteMany({ where: { projectId: project.id } });

  // Reset file statuses to PARSED
  await prisma.file.updateMany({
    where: { projectId: project.id, status: { in: ["FAILED", "TRANSFORMED"] } },
    data: { status: "PARSED", outputStorageKey: null, errorMessage: null },
  });

  // Reset project to ANALYZING
  await prisma.project.update({
    where: { id: project.id },
    data: { status: "ANALYZING", transformedLoc: 0, completedAt: null },
  });

  // Re-run pipeline
  const { runPipeline } = await import("../lib/pipeline.js");
  const io = req.app.get("io");
  if (io) {
    runPipeline(project.id, io).catch((err: Error) =>
      logger.error("Retry pipeline failed", { projectId: project.id, error: err.message })
    );
  }

  res.json({ message: "Pipeline retry started", projectId: project.id });
});

// Approve review gate and continue pipeline
transformRouter.post("/:projectId/approve", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");
  if (project.status !== "AWAITING_REVIEW") throw createHttpError(409, `Project is not awaiting review (status: ${project.status})`);

  // Find the pending review gate
  const gate = await prisma.reviewGate.findFirst({
    where: { projectId: project.id, status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });

  if (!gate) throw createHttpError(404, "No pending review gate found");

  const feedback = req.body?.feedback || "";

  // Approve the gate
  await prisma.reviewGate.update({
    where: { id: gate.id },
    data: {
      status: "APPROVED",
      reviewerId: req.user!.id,
      feedback,
      resolvedAt: new Date(),
    },
  });

  // Continue pipeline
  const { resumePipelineAfterReview } = await import("../lib/pipeline.js");
  const io = req.app.get("io");
  if (io) {
    resumePipelineAfterReview(project.id, io).catch((err: Error) =>
      logger.error("Resume pipeline failed", { projectId: project.id, error: err.message })
    );
  }

  res.json({ message: "Review approved, pipeline resuming", projectId: project.id });
});

// Reject review gate
transformRouter.post("/:projectId/reject", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");
  if (project.status !== "AWAITING_REVIEW") throw createHttpError(409, `Project is not awaiting review`);

  const gate = await prisma.reviewGate.findFirst({
    where: { projectId: project.id, status: "PENDING" },
    orderBy: { createdAt: "desc" },
  });
  if (!gate) throw createHttpError(404, "No pending review gate found");

  await prisma.reviewGate.update({
    where: { id: gate.id },
    data: {
      status: "REJECTED",
      reviewerId: req.user!.id,
      feedback: req.body?.feedback || "Rejected by reviewer",
      resolvedAt: new Date(),
    },
  });

  await prisma.project.update({
    where: { id: project.id },
    data: { status: "FAILED" },
  });

  const io = req.app.get("io");
  if (io) {
    const { emitProjectStatus } = await import("../lib/socket.js");
    emitProjectStatus(io, project.id, { status: "FAILED", progress: 0, message: "Review rejected by user" });
  }

  res.json({ message: "Review rejected, pipeline stopped", projectId: project.id });
});


