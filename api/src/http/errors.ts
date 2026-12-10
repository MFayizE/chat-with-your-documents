import type { ErrorRequestHandler } from "express";
import { MulterError } from "multer";
import { ZodError } from "zod";
import { log } from "../log.js";

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export const notFound = (what = "Not found") => new HttpError(404, what);

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message, code: err.code });
    return;
  }
  if (err instanceof ZodError) {
    res.status(400).json({ error: err.issues[0]?.message ?? "Invalid request" });
    return;
  }
  if (err instanceof MulterError) {
    const message =
      err.code === "LIMIT_FILE_SIZE" ? "That file is too large." : "The upload could not be read.";
    res.status(413).json({ error: message });
    return;
  }
  // Body-parser errors: report them, but never log their message, which can quote the body
  // (and so a password).
  const type = (err as { type?: string })?.type;
  if (type === "entity.parse.failed") {
    res.status(400).json({ error: "The request could not be read." });
    return;
  }
  if (type === "entity.too.large") {
    res.status(413).json({ error: "That request is too large." });
    return;
  }
  // The client went away mid-upload: nothing to report, and nobody to report it to.
  if ((err as Error)?.message === "Request aborted" || (err as { code?: string })?.code === "ECONNRESET") {
    if (!res.headersSent) res.status(400).json({ error: "The upload was interrupted." });
    return;
  }
  // Never echo internals (or document text) back to the client.
  log.error("unhandled error", { path: req.path, error: (err as Error)?.message, stack: (err as Error)?.stack });
  res.status(500).json({ error: "Something went wrong. Please try again." });
};
