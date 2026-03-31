import { Server as SocketIOServer, Socket } from "socket.io";
import { logger } from "./logger.js";

export function setupSocketHandlers(io: SocketIOServer): void {
  io.on("connection", (socket: Socket) => {
    logger.debug(`Socket connected: ${socket.id}`);

    // Join project-specific room for real-time updates
    socket.on("join:project", (projectId: string) => {
      socket.join(`project:${projectId}`);
      logger.debug(`Socket ${socket.id} joined project:${projectId}`);
    });

    socket.on("leave:project", (projectId: string) => {
      socket.leave(`project:${projectId}`);
    });

    socket.on("disconnect", () => {
      logger.debug(`Socket disconnected: ${socket.id}`);
    });
  });
}

// Emit helpers for use in route handlers
export function emitProjectStatus(
  io: SocketIOServer,
  projectId: string,
  data: { status: string; progress?: number; message?: string }
): void {
  io.to(`project:${projectId}`).emit("project:status", { projectId, ...data });
}

export function emitFileStatus(
  io: SocketIOServer,
  projectId: string,
  fileId: string,
  data: { status: string; message?: string }
): void {
  io.to(`project:${projectId}`).emit("file:status", { projectId, fileId, ...data });
}
