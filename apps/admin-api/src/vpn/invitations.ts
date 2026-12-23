import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";

export const enrollmentRequest = z.strictObject({
  invitation: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  publicKey: z
    .string()
    .regex(/^[A-Za-z0-9+/]{43}=$/)
    .refine((value) => {
      const bytes = Buffer.from(value, "base64");
      return (
        bytes.length === 32 && bytes.toString("base64") === value && bytes.some((byte) => byte !== 0)
      );
    }),
  label: z.string().trim().min(1).max(64),
});

function fingerprint(value: string) {
  return createHash("sha256").update(value).digest("hex");
}

export function initEnrollment(database: DatabaseSync) {
  database.exec(`
    CREATE TABLE IF NOT EXISTS vpn_invitation (
      digest TEXT PRIMARY KEY, expires INTEGER NOT NULL, consumed INTEGER
    );
    CREATE TABLE IF NOT EXISTS vpn_request (
      id INTEGER PRIMARY KEY, public_key TEXT NOT NULL UNIQUE, label TEXT NOT NULL,
      requested_at INTEGER NOT NULL, state TEXT NOT NULL
    );
  `);
}

export function invite(database: DatabaseSync, now = Date.now()) {
  const token = randomBytes(32).toString("base64url");
  const expires = now + 30 * 60 * 1000;
  database
    .prepare("INSERT INTO vpn_invitation(digest, expires) VALUES (?, ?)")
    .run(fingerprint(token), expires);
  return { token, expires };
}

export function requestEnrollment(database: DatabaseSync, body: unknown, now = Date.now()) {
  const input = enrollmentRequest.parse(body);
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = database
      .prepare(
        "UPDATE vpn_invitation SET consumed = ? WHERE digest = ? AND consumed IS NULL AND expires > ?",
      )
      .run(now, fingerprint(input.invitation), now);
    if (result.changes !== 1) throw new Error("Invitación caducada o ya utilizada.");
    const request = database
      .prepare(
        "INSERT INTO vpn_request(public_key, label, requested_at, state) VALUES (?, ?, ?, 'requested')",
      )
      .run(input.publicKey, input.label, now);
    database.exec("COMMIT");
    return { id: request.lastInsertRowid, state: "requested" as const };
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}
