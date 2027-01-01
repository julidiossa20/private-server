import { z } from "zod";

const migrationName = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,150}$/);
const status = z.strictObject({
  pending: z.array(migrationName).max(1024),
  // Applied in the database but unknown to the new revision (e.g. a squashed baseline that
  // does not declare the history it replaces). Optional so existing probes stay valid.
  unrecognized: z.array(migrationName).max(1024).optional(),
});

export function pendingCount(output: string) {
  if (output.length > 65536) throw Error("Respuesta de migraciones demasiado grande.");
  const answer = status.safeParse(JSON.parse(output));
  if (!answer.success) throw Error("Estado de migraciones no verificable.");
  const unknown = answer.data.unrecognized ?? [];
  if (unknown.length)
    throw Error(
      "La base tiene migraciones aplicadas que esta revisión no reconoce (" +
        unknown.slice(0, 3).join(", ") +
        (unknown.length > 3 ? "…" : "") +
        "). No se actualiza para no alterar el historial; publica una revisión que declare esa línea base.",
    );
  return answer.data.pending.length;
}
