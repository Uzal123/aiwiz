import { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger.js";

export interface ApiError extends Error {
  statusCode?: number;
  details?: unknown;
}

export function errorHandler(err: ApiError, req: Request, res: Response, _next: NextFunction): void {
  const statusCode = err.statusCode || 500;
  const message = statusCode === 500 ? "Internal server error" : err.message;

  if (statusCode >= 500) {
    logger.error("Unhandled error", { error: err.message, stack: err.stack, path: req.path });
  }

  res.status(statusCode).json({
    error: message,
    ...(process.env.NODE_ENV === "development" && { stack: err.stack, details: err.details }),
  });
}

export function createHttpError(statusCode: number, message: string, details?: unknown): ApiError {
  const err = new Error(message) as ApiError;
  err.statusCode = statusCode;
  err.details = details;
  return err;
}
