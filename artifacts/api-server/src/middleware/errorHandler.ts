import type { Request, Response, NextFunction } from "express";
import { logger } from "../lib/logger";

export interface AppError extends Error {
  statusCode?: number;
  code?: string;
  field?: string;
}

export function createError(message: string, statusCode = 400, code?: string, field?: string): AppError {
  const err: AppError = new Error(message);
  err.statusCode = statusCode;
  if (code) err.code = code;
  if (field) err.field = field;
  return err;
}

export function errorHandler(
  err: AppError,
  req: Request,
  res: Response,
  _next: NextFunction,
): void {
  // Library errors (body-parser, multer) carry a 4xx status/limit code rather than statusCode.
  const libStatus = (err as any).status;
  let status = err.statusCode ?? (typeof libStatus === "number" && libStatus >= 400 && libStatus < 600 ? libStatus : undefined);
  if (status === undefined) {
    const code = (err as any).code;
    status = typeof code === "string" && code.startsWith("LIMIT_") ? 413 : 500;
  }
  const userId = (req as any).userId;

  if (status >= 500) {
    logger.error(
      {
        err,
        cause: (err as any).cause,
        stack: err.stack,
        method: req.method,
        url: req.url,
        userId,
        statusCode: status,
      },
      "Unhandled error"
    );
  } else {
    logger.warn(
      {
        message: err.message,
        method: req.method,
        url: req.url,
        userId,
        statusCode: status,
      },
      "Client error"
    );
  }

  // Never leak internal error text (database messages, stack hints) for unexpected server errors.
  // Deliberate errors raised with createError() carry a statusCode and keep their message.
  const unexpected = status >= 500 && !err.statusCode;
  const publicMessage = unexpected ? "Internal server error" : err.message || "Request failed";

  if (res.headersSent) return;
  res.status(status).json({
    error: publicMessage,
    ...(err.code && !unexpected ? { code: err.code } : {}),
    ...(err.field && !unexpected ? { field: err.field, message: err.message } : {}),
  });
}
