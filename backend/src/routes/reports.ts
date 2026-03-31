import { Router, Request, Response } from "express";
import { prisma } from "../lib/prisma.js";
import { getPresignedUrl } from "../lib/storage.js";
import { createHttpError } from "../middleware/error-handler.js";

export const reportRouter = Router();

// List reports for a project
reportRouter.get("/project/:projectId", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const reports = await prisma.report.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "desc" },
  });

  res.json({ reports });
});

// Get single report
reportRouter.get("/:id", async (req: Request, res: Response) => {
  const report = await prisma.report.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!report || report.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "Report not found");
  }

  res.json({ report });
});

// Get download URL for report artifact
reportRouter.get("/:id/download", async (req: Request, res: Response) => {
  const report = await prisma.report.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true } } },
  });

  if (!report || report.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "Report not found");
  }

  if (!report.storageKey) throw createHttpError(404, "Report artifact not available");

  const url = await getPresignedUrl(report.storageKey);
  res.json({ url });
});
