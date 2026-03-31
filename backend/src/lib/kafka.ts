/**
 * Event bus — lightweight event logging.
 *
 * Previously used Kafka for message queuing, but since the pipeline runs
 * inline (no separate consumer workers), this is now a simple logger.
 * Events are logged for audit/debugging. Can be replaced with a real
 * message broker when worker-based processing is needed.
 */
import { logger } from "./logger.js";

export async function publishEvent(topic: string, key: string, value: object): Promise<void> {
  logger.info("Event published", { topic, key, summary: Object.keys(value).join(",") });
}

// Standard topic names (kept for reference / future use)
export const TOPICS = {
  PARSE_JOB: "aiwiz.parse.job",
  PARSE_RESULT: "aiwiz.parse.result",
  ANALYSIS_JOB: "aiwiz.analysis.job",
  ANALYSIS_RESULT: "aiwiz.analysis.result",
  TRANSFORM_JOB: "aiwiz.transform.job",
  TRANSFORM_RESULT: "aiwiz.transform.result",
  PROJECT_STATUS: "aiwiz.project.status",
} as const;
