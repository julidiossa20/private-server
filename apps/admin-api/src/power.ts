import { z } from "zod";

export type PowerAction = "reboot" | "poweroff";
export const powerWords = { reboot: "REINICIAR", poweroff: "APAGAR" } as const;
export const powerDelayMs = 3000;
export const powerRequest = z.strictObject({
  action: z.enum(["reboot", "poweroff"]),
  confirmation: z.string().max(32),
  acknowledgeOperations: z.boolean().default(false),
});

/** Fixed systemctl arguments: nothing sent by the client reaches the command line. */
export function powerCommand(action: PowerAction) {
  return action === "reboot" ? (["reboot"] as const) : (["poweroff"] as const);
}

export type PowerBlocker = { label: string; hard: boolean };

/** Deployments and platform updates cannot be interrupted; the rest needs an explicit acknowledgement. */
export function powerBlockers(
  operations: { kind: string; label: string }[],
  extra: PowerBlocker[] = [],
): PowerBlocker[] {
  const seen = new Set<string>();
  return [
    ...extra,
    ...operations.map((item) => ({ label: item.label, hard: item.kind === "deployment" })),
  ].filter((item) => !seen.has(item.label) && Boolean(seen.add(item.label)));
}

export type PowerDecision =
  | { ok: true; action: PowerAction; acknowledged: string[] }
  | { ok: false; status: number; error: string; blockers?: PowerBlocker[] };

export function evaluatePower(input: unknown, blockers: PowerBlocker[]): PowerDecision {
  const parsed = powerRequest.safeParse(input);
  if (!parsed.success) return { ok: false, status: 400, error: "Solicitud de energía no válida." };
  const { action, confirmation, acknowledgeOperations } = parsed.data;
  if (confirmation !== powerWords[action])
    return {
      ok: false,
      status: 400,
      error: "Escribe " + powerWords[action] + " en mayúsculas para confirmar.",
    };
  const hard = blockers.filter((item) => item.hard);
  if (hard.length)
    return {
      ok: false,
      status: 409,
      error: "Espera a que termine: " + hard.map((item) => item.label).join(", ") + ".",
      blockers,
    };
  if (blockers.length && !acknowledgeOperations)
    return {
      ok: false,
      status: 409,
      error: "Hay operaciones en curso. Revísalas y confirma que quieres interrumpirlas.",
      blockers,
    };
  return { ok: true, action, acknowledged: blockers.map((item) => item.label) };
}
