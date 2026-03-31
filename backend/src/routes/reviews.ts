import { Router, Request, Response } from "express";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { publishEvent, TOPICS } from "../lib/kafka.js";
import { createHttpError } from "../middleware/error-handler.js";
import { logger } from "../lib/logger.js";

export const reviewRouter = Router();

const reviewDecisionSchema = z.object({
  status: z.enum(["APPROVED", "REJECTED"]),
  feedback: z.string().max(5000).optional(),
});

// Get review gates for a project
reviewRouter.get("/project/:projectId", async (req: Request, res: Response) => {
  const project = await prisma.project.findFirst({
    where: { id: req.params.projectId, tenantId: req.user!.tenantId },
  });
  if (!project) throw createHttpError(404, "Project not found");

  const gates = await prisma.reviewGate.findMany({
    where: { projectId: project.id },
    orderBy: { createdAt: "desc" },
    include: { reviewer: { select: { id: true, name: true, email: true } } },
  });

  res.json({ gates });
});

// Get single review gate details
reviewRouter.get("/:id", async (req: Request, res: Response) => {
  const gate = await prisma.reviewGate.findUnique({
    where: { id: req.params.id },
    include: {
      project: { select: { tenantId: true, name: true } },
      reviewer: { select: { id: true, name: true, email: true } },
    },
  });

  if (!gate || gate.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "Review gate not found");
  }

  res.json({ gate });
});

// Submit review decision
reviewRouter.post("/:id/decide", async (req: Request, res: Response) => {
  const parsed = reviewDecisionSchema.safeParse(req.body);
  if (!parsed.success) throw createHttpError(400, "Validation failed", parsed.error.flatten());

  const gate = await prisma.reviewGate.findUnique({
    where: { id: req.params.id },
    include: { project: { select: { tenantId: true, id: true } } },
  });

  if (!gate || gate.project.tenantId !== req.user!.tenantId) {
    throw createHttpError(404, "Review gate not found");
  }

  if (gate.status !== "PENDING") {
    throw createHttpError(409, `Review gate already ${gate.status}`);
  }

  const updated = await prisma.reviewGate.update({
    where: { id: gate.id },
    data: {
      status: parsed.data.status,
      feedback: parsed.data.feedback,
      reviewerId: req.user!.id,
      resolvedAt: new Date(),
    },
  });

  // If approved, continue pipeline
  if (parsed.data.status === "APPROVED") {
    await publishEvent(TOPICS.TRANSFORM_JOB, gate.project.id, {
      type: "REVIEW_APPROVED",
      projectId: gate.project.id,
      gateId: gate.id,
      stage: gate.stage,
    });
  }

  logger.info("Review decision submitted", {
    gateId: gate.id,
    projectId: gate.project.id,
    decision: parsed.data.status,
  });

  res.json({ gate: updated });
});
