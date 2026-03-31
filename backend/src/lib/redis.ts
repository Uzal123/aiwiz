// Valkey client — uses ioredis (wire-compatible with Valkey/Redis protocol)
import Redis from "ioredis";
import { logger } from "./logger.js";

export const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
  maxRetriesPerRequest: 3,
  lazyConnect: true,
});

redis.on("error", (err) => logger.error("Valkey error", err));
redis.on("connect", () => logger.info("Valkey connected"));

redis.connect().catch((err) => logger.error("Valkey connection failed", err));
