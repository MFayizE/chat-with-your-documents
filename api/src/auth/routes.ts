import { Router, type Request } from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { z } from "zod";
import { pool } from "../db/pool.js";
import { HttpError } from "../http/errors.js";
import { hashPassword, verifyPassword } from "./password.js";
import {
  SESSION_COOKIE,
  clearSessionCookie,
  createSession,
  currentUser,
  destroySession,
  requireUser,
  setSessionCookie,
} from "./sessions.js";

const credentials = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email({ message: "Enter a valid email address." })),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters.")
    .max(200, "Password is too long."),
});

// Dummy hash so a login for an unknown email costs the same time as a real one.
const DUMMY_HASH = await hashPassword("timing-equalizer-not-a-real-password");

export function authRouter() {
  const r = Router();
  const test = process.env.NODE_ENV === "test";
  const message = { error: "Too many attempts. Please wait a few minutes." };
  const ip = (req: Request) => ipKeyGenerator(req.ip ?? "unknown");
  // Password guessing is limited per account, keyed on the email alone: a client IP can be faked
  // through X-Forwarded-For, an email cannot be rotated without changing the account attacked.
  // The cost is that someone who knows an email can lock that account out for 15 minutes.
  const perAccount = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: test ? 1000 : 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    keyGenerator: (req) => `acct|${String(req.body?.email ?? "").trim().toLowerCase()}`,
    message,
  });
  // A looser cap per IP slows mass sign-ups and credential stuffing across many emails.
  const perIp = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: test ? 1000 : 300,
    standardHeaders: false,
    legacyHeaders: false,
    keyGenerator: ip,
    message,
  });

  r.post("/signup", perIp, perAccount, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const passwordHash = await hashPassword(password);
    const { rows } = await pool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash) VALUES ($1, $2)
       ON CONFLICT (lower(email)) DO NOTHING RETURNING id`,
      [email, passwordHash],
    );
    const id = rows[0]?.id;
    if (!id) throw new HttpError(409, "An account with this email already exists. Sign in instead.");
    const { token, expires } = await createSession(id);
    setSessionCookie(res, token, expires);
    res.status(201).json({ user: { id, email } });
  });

  r.post("/login", perIp, perAccount, async (req, res) => {
    const { email, password } = credentials.parse(req.body);
    const { rows } = await pool.query<{ id: string; password_hash: string }>(
      "SELECT id, password_hash FROM users WHERE lower(email) = $1",
      [email],
    );
    const user = rows[0];
    const ok = await verifyPassword(password, user?.password_hash ?? DUMMY_HASH);
    if (!user || !ok) throw new HttpError(401, "Wrong email or password.");
    const { token, expires } = await createSession(user.id);
    setSessionCookie(res, token, expires);
    res.json({ user: { id: user.id, email } });
  });

  r.post("/logout", async (req, res) => {
    await destroySession(req.cookies?.[SESSION_COOKIE]);
    clearSessionCookie(res);
    res.json({ ok: true });
  });

  r.get("/me", requireUser, (req, res) => {
    res.json({ user: currentUser(req) });
  });

  // Deleting the account removes every document, chunk, vector, file and chat (FK cascades).
  r.delete("/account", requireUser, async (req, res) => {
    const { password } = z.object({ password: z.string() }).parse(req.body);
    const user = currentUser(req);
    const { rows } = await pool.query<{ password_hash: string }>(
      "SELECT password_hash FROM users WHERE id = $1",
      [user.id],
    );
    if (!rows[0] || !(await verifyPassword(password, rows[0].password_hash))) {
      throw new HttpError(403, "Wrong password. Your account was not deleted.");
    }
    await pool.query("DELETE FROM users WHERE id = $1", [user.id]);
    clearSessionCookie(res);
    res.json({ deleted: true });
  });

  return r;
}
