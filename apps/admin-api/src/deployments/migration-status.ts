import { z } from "zod";

const status = z.strictObject({
  pending: z.array(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,150}$/)).max(1024),
});

export function pendingCount(output: string) {
  if (output.length > 65536) throw Error("Respuesta de migraciones demasiado grande.");
  const answer = status.safeParse(JSON.parse(output));
  if (!answer.success) throw Error("Estado de migraciones no verificable.");
  return answer.data.pending.length;
}
