import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { Request } from "express";
import { z } from "zod";

export const usernameSchema = z.string().regex(/^[a-z][a-z0-9_-]{2,31}$/);
export const loginSchema = z.strictObject({
  username: usernameSchema,
  password: z.string().min(1).max(256),
});
export const sessionCookie = "__Host-ps-session";
export const sessionLifetime = 8 * 60 * 60 * 1000;
const dummy = `${"0".repeat(32)}.${"0".repeat(128)}`;

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 }, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

export async function hashPassword(password: string) {
  const salt = randomBytes(16).toString("hex");
  return `${salt}.${(await derive(password, salt)).toString("hex")}`;
}

export async function checkPassword(password: string, stored?: string) {
  const [salt, digest] = (stored ?? dummy).split(".");
  if (!salt || !digest || !/^[a-f0-9]{128}$/.test(digest)) return false;
  const matches = timingSafeEqual(await derive(password, salt), Buffer.from(digest, "hex"));
  return Boolean(stored) && matches;
}

export function tokenDigest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export function issueSession(database: DatabaseSync, username: string) {
  const token = randomBytes(32).toString("hex");
  const csrf = randomBytes(24).toString("hex");
  database.prepare("DELETE FROM sessions WHERE expires < ?").run(Date.now());
  database
    .prepare("INSERT INTO sessions VALUES (?, ?, ?, ?)")
    .run(tokenDigest(token), username, csrf, Date.now() + sessionLifetime);
  return { token, csrf };
}

export function findSession(database: DatabaseSync, request: Request) {
  const token = request.headers.cookie
    ?.split(/;\s*/)
    .find((part) => part.startsWith(`${sessionCookie}=`))
    ?.slice(sessionCookie.length + 1);
  if (!token || !/^[a-f0-9]{64}$/.test(token)) return undefined;
  const key = tokenDigest(token);
  const row = database
    .prepare("SELECT username, csrf FROM sessions WHERE token_hash = ? AND expires > ?")
    .get(key, Date.now());
  if (typeof row?.username === "string" && typeof row.csrf === "string") {
    return { key, username: row.username, csrf: row.csrf };
  }
  return undefined;
}

export function loginGuard() {
  const attempts = new Map<string, { count: number; until: number }>();
  let active = 0;
  return {
    allow(ip: string) {
      const now = Date.now();
      for (const [key, value] of attempts) {
        if (value.until <= now) attempts.delete(key);
      }
      const entry = attempts.get(ip) ?? { count: 0, until: now + 15 * 60_000 };
      if (entry.count >= 6 || (attempts.size >= 256 && !attempts.has(ip)) || active >= 2) {
        return false;
      }
      entry.count++;
      active++;
      attempts.set(ip, entry);
      return true;
    },
    finish() {
      active--;
    },
  };
}
