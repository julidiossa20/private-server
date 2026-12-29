import { z } from "zod";

type Rule = {
  kind: string;
  label: string;
  example?: string;
  group?: string;
  min?: number;
  max?: number;
  automatic?: string;
  options?: string[];
};
export function inputIssues(
  vars: { name: string; input?: Rule }[],
  values: Record<string, string>,
  updating: boolean,
) {
  const errors: Record<string, string> = {};
  const groups = new Map<string, string[]>();
  for (const f of vars) {
    const rule = f.input;
    const val = values[f.name];
    if (!rule) continue;
    if (rule.group) groups.set(rule.group, [...(groups.get(rule.group) ?? []), f.name]);
    if (!val) continue;
    const kind = rule.kind;
    const invalid =
      rule.automatic ||
      (kind === "email" && !z.email().safeParse(val).success) ||
      (kind === "password" && (val.length < (rule.min ?? 12) || val.length > 128)) ||
      (kind === "identifier" && !/^[a-z][a-z0-9_]{0,62}$/.test(val)) ||
      (kind === "flag" && !["0", "1"].includes(val)) ||
      (kind === "uuid" && !z.string().uuid().safeParse(val).success) ||
      (kind === "number" &&
        (!/^\d+$/.test(val) ||
          !Number.isSafeInteger(Number(val)) ||
          Number(val) < (rule.min ?? 1) ||
          Number(val) > (rule.max ?? Number.MAX_SAFE_INTEGER))) ||
      (kind === "url" && !z.url().safeParse(val).success) ||
      (kind === "enum" && !rule.options?.includes(val)) ||
      (kind === "origins" &&
        !val.split(",").every((s) => {
          try {
            const u = new URL(s.trim());
            return u.protocol === "https:" && u.origin === s.trim();
          } catch {
            return false;
          }
        }));
    if (invalid)
      errors["values." + f.name] =
        "Revisa " + rule.label.toLowerCase() + ". " + (rule.example ? "Ejemplo: " + rule.example : "");
  }
  if (!updating)
    for (const names of groups.values())
      if (names.some((k) => Boolean(values[k])))
        for (const key of names)
          if (!values[key])
            errors["values." + key] = "Completa los datos de este grupo o deja todos en blanco.";
  return errors;
}
