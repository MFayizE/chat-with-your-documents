import cookieParser from "cookie-parser";
import express, { type NextFunction, type Request, type Response } from "express";
import { authRouter } from "./auth/routes.js";
import { chatRouter } from "./chat/routes.js";
import { config } from "./config.js";
import { pool } from "./db/pool.js";
import { documentsRouter } from "./documents/routes.js";
import { HttpError, errorHandler } from "./http/errors.js";
import { log } from "./log.js";

/**
 * CSRF guard. The session cookie is SameSite=Lax, and on top of that any state-changing request
 * that carries an Origin header must come from the app's own origin.
 */
function sameOrigin(req: Request, _res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.get("origin");
  if (origin && origin !== config.APP_ORIGIN) throw new HttpError(403, "Cross-site request blocked.");
  next();
}

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY);
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    // Every response is per-user. Never let a browser or proxy keep a copy (back button after
    // sign-out, shared computers).
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use((req, res, next) => {
    const t = Date.now();
    res.on("finish", () => {
      // Route shape only: ids are masked and the query string dropped, so logs never carry user data.
      const path = (req.originalUrl.split("?")[0] ?? "").replace(/[0-9a-f]{8}-[0-9a-f-]{27}/gi, ":id");
      if (path !== "/api/health") {
        log.info("http", { method: req.method, path, status: res.statusCode, ms: Date.now() - t });
      }
    });
    next();
  });
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(sameOrigin);

  app.get("/api/health", async (_req, res) => {
    await pool.query("SELECT 1");
    res.json({ ok: true });
  });
  app.use("/api/auth", authRouter());
  app.use("/api/documents", documentsRouter());
  app.use("/api", chatRouter());
  app.use("/api", (_req, _res) => {
    throw new HttpError(404, "Not found.");
  });
  app.use(errorHandler);
  return app;
}
