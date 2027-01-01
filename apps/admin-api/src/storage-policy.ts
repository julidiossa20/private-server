import { randomUUID } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type { Residual } from "./retired-cleanup.js";

// Retention policy for the internal disk. Nothing is removed automatically unless the
// administrator turns "auto" on; even then only residuals that nothing references qualify.

const days = z.int().min(1).max(365);
export const retentionPolicy = z.strictObject({
  auto: z.boolean(),
  revisionsDays: days,
  downloadsDays: days,
  archivedDays: days,
});
export type RetentionPolicy = z.infer<typeof retentionPolicy>;
export type PolicyRun = { at: string; removed: number; freed: number; error?: string };

export const defaultPolicy: RetentionPolicy = {
  auto: false,
  revisionsDays: 30,
  downloadsDays: 7,
  archivedDays: 30,
};

const stored = z.object({
  policy: retentionPolicy,
  lastRun: z
    .object({ at: z.string(), removed: z.number(), freed: z.number(), error: z.string().optional() })
    .optional(),
});

const day = 86_400_000;

/** What the policy removes now: residuals and compressed downloads older than their limit. */
export function policySelection(
  policy: RetentionPolicy,
  rows: Residual[],
  archives: { id: string; bytes: number; age?: number }[],
) {
  const limit = {
    revision: policy.revisionsDays,
    extraction: policy.downloadsDays,
    archived: policy.archivedDays,
  };
  const residuals = rows.filter((row) => row.age >= limit[row.kind] * day);
  const downloads = archives.filter((row) => (row.age ?? 0) >= policy.downloadsDays * day).slice(0, 100);
  return {
    residuals: residuals.map((row) => row.name),
    archives: downloads.map((row) => row.id),
    bytes: [...residuals, ...downloads].reduce((sum, row) => sum + row.bytes, 0),
  };
}

export function policyStore(state: string) {
  const file = join(state, ".retention-policy.json");
  const read = async () =>
    readFile(file, "utf8")
      .then((raw) => stored.parse(JSON.parse(raw)))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return { policy: defaultPolicy, lastRun: undefined };
        throw error;
      });
  const write = async (value: z.infer<typeof stored>) => {
    const temp = join(state, ".retention-" + randomUUID());
    await writeFile(temp, JSON.stringify(value), { flag: "wx", mode: 0o600 });
    await rename(temp, file);
  };
  return {
    read,
    async save(policy: RetentionPolicy) {
      const current = await read().catch(() => ({ policy, lastRun: undefined }));
      await write({ ...current, policy });
    },
    async recordRun(lastRun: PolicyRun) {
      const current = await read();
      await write({ ...current, lastRun });
    },
  };
}
