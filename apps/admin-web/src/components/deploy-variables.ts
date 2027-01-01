import type { InputGuide } from "./field-guide";

/** Variable reported by the repository analysis. Newer servers may add optional metadata. */
export type DeployVariable = {
  name: string;
  secret: boolean;
  required: boolean;
  fallback?: string;
  uses: string[];
  input?: InputGuide;
  /** Already stored on the server (update of an installed application). */
  configured?: boolean;
  /** Value resolved by the server without user input. */
  automatic?: boolean | string;
};

export type EnvEntry = { key: string; value: string };
export type SkipReason = "format" | "managed" | "undeclared" | "empty" | "length" | "example" | "server";
export type EnvMerge = {
  values: Record<string, string>;
  applied: string[];
  /** `detail` carries the server's reason. It never contains values. */
  skipped: { key: string; reason: SkipReason; detail?: string }[];
  /** Line numbers that are not KEY=VALUE assignments. Values are never reported. */
  invalidLines: number[];
};

const keyPattern = /^[A-Za-z_][A-Za-z0-9_]{0,95}$/;
export const maxValueLength = 2048;
/** Same limit as POST /api/repositories/env. */
export const maxEnvChars = 12000;

/** Response of POST /api/repositories/env. Values are only those accepted by the server. */
export type ServerEnv = {
  values: Record<string, string>;
  skipped: { line: number; key?: string; reason: string }[];
  unknown?: string[];
};

/** Turns the server's interpretation into entries for `mergeEnv` plus skipped keys. */
export function fromServerEnv(result: ServerEnv) {
  const entries: EnvEntry[] = Object.entries(result.values ?? {}).map(([key, value]) => ({
    key,
    value,
  }));
  const invalidLines = result.skipped
    .filter((item) => !item.key && item.line > 0)
    .map((item) => item.line);
  const skipped: EnvMerge["skipped"] = [
    ...result.skipped
      .filter((item): item is { line: number; key: string; reason: string } => Boolean(item.key))
      .map((item) => ({ key: item.key, reason: "server" as const, detail: item.reason })),
    ...(result.unknown ?? []).map((key) => ({ key, reason: "undeclared" as const })),
  ];
  return { entries, invalidLines, skipped };
}

/** Parses .env text: comments, blank lines, `export`, quotes and inline comments. */
export function parseEnv(text: string): { entries: EnvEntry[]; invalidLines: number[] } {
  const entries: EnvEntry[] = [];
  const invalidLines: number[] = [];
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!match?.[1]) {
      invalidLines.push(index + 1);
      continue;
    }
    let value = match[2] ?? "";
    const quote = value[0];
    if ((quote === '"' || quote === "'") && value.lastIndexOf(quote) > 0) {
      value = value.slice(1, value.lastIndexOf(quote));
      if (quote === '"') value = value.replace(/\\(["\\])/g, "$1");
    } else value = value.replace(/\s+#.*$/, "").trim();
    entries.push({ key: match[1], value });
  }
  return { entries, invalidLines };
}

/** Example values copied from templates must not become production secrets. */
export function looksLikeExample(value: string) {
  return /^(?:change[-_ ]?me|changeit|replace[-_ ]?me|example|sample|password|secret|test|dummy|todo|x{3,}|\*{3,}|<.*>|\$\{.*\})$/i.test(
    value.trim(),
  );
}

/**
 * Applies parsed entries to the current values. Only declared variables that the user may set are
 * accepted; automatic ones stay with the server.
 */
export function mergeEnv(
  entries: EnvEntry[],
  variables: DeployVariable[],
  isManaged: (variable: DeployVariable) => boolean,
  values: Record<string, string>,
  invalidLines: number[] = [],
): EnvMerge {
  const next = { ...values };
  const applied: string[] = [];
  const skipped: EnvMerge["skipped"] = [];
  const byName = new Map(variables.map((variable) => [variable.name, variable]));
  for (const { key, value } of entries) {
    const variable = byName.get(key);
    const reason: SkipReason | undefined = !keyPattern.test(key)
      ? "format"
      : !variable
        ? "undeclared"
        : isManaged(variable)
          ? "managed"
          : !value
            ? "empty"
            : value.length > maxValueLength
              ? "length"
              : variable.secret && looksLikeExample(value)
                ? "example"
                : undefined;
    if (reason) {
      skipped.push({ key: keyPattern.test(key) ? key : key.slice(0, 40), reason });
      continue;
    }
    next[key] = value;
    if (!applied.includes(key)) applied.push(key);
  }
  return { values: next, applied, skipped, invalidLines };
}

const reasons: Record<SkipReason, string> = {
  format: "nombre no válido",
  managed: "la gestiona el servidor",
  undeclared: "el proyecto no la declara",
  empty: "sin valor",
  length: "supera 2048 caracteres",
  example: "parece un valor de ejemplo",
  server: "no admitida",
};

/** Human summary of an import. It names keys only, never values. */
export function describeMerge(result: EnvMerge) {
  const parts: string[] = [];
  parts.push(
    result.applied.length === 1
      ? "Se ha aplicado 1 variable."
      : `Se han aplicado ${result.applied.length} variables.`,
  );
  if (result.skipped.length)
    parts.push(
      "Omitidas: " +
        result.skipped
          .map(
            (item) =>
              `${item.key} (${(item.detail ?? reasons[item.reason]).replace(/\.$/, "").toLowerCase()})`,
          )
          .join(", ") +
        ".",
    );
  if (result.invalidLines.length)
    parts.push("Líneas sin formato CLAVE=VALOR: " + result.invalidLines.slice(0, 10).join(", ") + ".");
  return parts.join(" ");
}

export function isAutomatic(variable: DeployVariable) {
  return Boolean(variable.input?.automatic || variable.automatic);
}

/**
 * Splits the analysis into what the user must fill now, what is optional and what the server
 * manages. On updates, stored values are kept and only new mandatory variables are requested.
 */
export function classifyVariables(
  variables: DeployVariable[],
  {
    managed,
    stored = [],
    updating = false,
  }: { managed: (variable: DeployVariable) => boolean; stored?: string[]; updating?: boolean },
) {
  const automatic: DeployVariable[] = [];
  const required: DeployVariable[] = [];
  const optional: DeployVariable[] = [];
  for (const variable of variables) {
    const configured = Boolean(variable.configured) || stored.includes(variable.name);
    if (managed(variable)) automatic.push(variable);
    else if (!configured && (variable.required || (!updating && variable.input?.group)))
      required.push(variable);
    else optional.push(variable);
  }
  return { automatic, required, optional };
}

export function pendingLabel(count: number) {
  if (count === 0) return "Configuración completa";
  return count === 1 ? "1 requiere configuración" : `${count} requieren configuración`;
}

const automaticNames: Record<string, string> = {
  token: "Clave aleatoria",
  uuid: "Identificador único",
  "database-owner": "Credencial interna de la base de datos",
  "database-migrations": "Conexión interna para migraciones",
  "database-app": "Conexión interna de la aplicación",
  local: "Valor interno del proyecto",
  proxy: "Puerto privado reservado",
  "external-file": "Archivo gestionado por el servidor",
};
export function automaticDescription(variable: DeployVariable, origins?: string) {
  if (variable.name === origins) return "Origen HTTPS derivado del dominio privado";
  const kind = variable.input?.automatic ?? variable.automatic;
  return (typeof kind === "string" && automaticNames[kind]) || "Generada por el servidor";
}

/** Suggests an application name from the repository URL. */
export function suggestName(repository: string) {
  const suggestion =
    repository
      .split("/")
      .at(-1)
      ?.toLowerCase()
      .replace(/\.git$/, "")
      .replace(/[^a-z0-9-]/g, "-")
      .slice(0, 32)
      .replace(/^-+|-+$/g, "") ?? "";
  return /^[a-z]/.test(suggestion) && suggestion.length >= 3
    ? suggestion
    : ("app-" + (suggestion || "demo")).slice(0, 32);
}

/** "owner / repo" for display. */
export function repositoryLabel(repository: string) {
  const parts = repository.replace(/\/+$/, "").split("/");
  return parts.slice(-2).join(" / ");
}
