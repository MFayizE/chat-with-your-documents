import { createHash, randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { pool } from "../db/pool.js";
import { config } from "../config.js";
import { HttpError } from "../http/errors.js";

export const SESSION_COOKIE = "vl_session";
const SESSION_DAYS = 7;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export type SessionUser = { id: string; email: string };

/** Creates a session and returns the raw token. Only its hash is stored. */
export async function createSession(userId: string): Promise<{ token: string; expires: Date }> {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 24 * 3600 * 1000);
  await pool.query("INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)", [
    userId,
    sha256(token),
    expires,
  ]);
  return { token, expires };
}

export async function destroySession(token: string | undefined) {
  if (!token) return;
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [sha256(token)]);
}

export function setSessionCookie(res: Response, token: string, expires: Date) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.NODE_ENV === "production" && config.APP_ORIGIN.startsWith("https://"),
    expires,
    path: "/",
  });
}

export function clearSessionCookie(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: "/" });
}

async function lookup(token: string | undefined): Promise<SessionUser | null> {
  if (!token) return null;
  const { rows } = await pool.query<SessionUser>(
    `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [sha256(token)],
  );
  return rows[0] ?? null;
}

/** Attaches req.user or rejects with 401. Every data route sits behind this. */
export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  const user = await lookup(req.cookies?.[SESSION_COOKIE]);
  if (!user) throw new HttpError(401, "Please sign in.");
  req.user = user;
  next();
}

/** Typed accessor for routes behind requireUser. */
export function currentUser(req: Request): SessionUser {
  if (!req.user) throw new HttpError(401, "Please sign in.");
  return req.user;
}
