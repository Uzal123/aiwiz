import "dotenv/config";
import "express-async-errors";
import express from "express";
import cors from "cors";
import helmet from "helmet";
import morgan from "morgan";
import { createServer } from "http";
import { Server as SocketIOServer } from "socket.io";
import { logger } from "./lib/logger.js";
import { prisma } from "./lib/prisma.js";
import { redis } from "./lib/redis.js";
import { errorHandler } from "./middleware/error-handler.js";
import { authMiddleware } from "./middleware/auth.js";
import { metricsMiddleware, metricsEndpoint } from "./middleware/metrics.js";
import { authRouter } from "./routes/auth.js";
import { projectRouter } from "./routes/projects.js";
import { fileRouter } from "./routes/files.js";
import { transformRouter } from "./routes/transform.js";
import { reviewRouter } from "./routes/reviews.js";
import { reportRouter } from "./routes/reports.js";
import { healthRouter } from "./routes/health.js";
import { setupSocketHandlers } from "./lib/socket.js";

const app = express();
const httpServer = createServer(app);

// Socket.IO for real-time progress
const io = new SocketIOServer(httpServer, {
  cors: { origin: process.env.FRONTEND_URL || "http://localhost:3000", credentials: true },
});
setupSocketHandlers(io);

// Global middleware
app.use(helmet());
app.use(cors({ origin: process.env.FRONTEND_URL || "http://localhost:3000", credentials: true }));
app.use(express.json({ limit: "50mb" }));
app.use(express.urlencoded({ extended: true }));
app.use(morgan("combined", { stream: { write: (msg) => logger.info(msg.trim()) } }));
app.use(metricsMiddleware);

// Public routes
app.use("/api/health", healthRouter);
app.use("/api/metrics", metricsEndpoint);
app.use("/api/auth", authRouter);

// Protected routes
app.use("/api/projects", authMiddleware, projectRouter);
app.use("/api/files", authMiddleware, fileRouter);
app.use("/api/transform", authMiddleware, transformRouter);
app.use("/api/reviews", authMiddleware, reviewRouter);
app.use("/api/reports", authMiddleware, reportRouter);

// Error handler
app.use(errorHandler);

// Expose io for route handlers
app.set("io", io);

const PORT = parseInt(process.env.BACKEND_PORT || "3001", 10);

httpServer.listen(PORT, () => {
  logger.info(`Aiwiz Backend running on port ${PORT}`);
});

// Graceful shutdown
const shutdown = async () => {
  logger.info("Shutting down...");
  httpServer.close();
  await prisma.$disconnect();
  redis.disconnect();
  process.exit(0);
};

process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

export { app, io };
