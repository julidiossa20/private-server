import type { DiskStatus } from "../storage.js";
import { contractVersion } from "./compose-review.js";
import { deploymentName, runtimeKey } from "./contracts.js";
import type { inspectRepository } from "./repository.js";

type Inspection = Awaited<ReturnType<typeof inspectRepository>>;
type Variable = NonNullable<Inspection["review"]>["variables"][number];
const documentary = "Referencia documental";
const storageRoot = "/mnt/private-storage/deployments";

export type VariableCategory = "required" | "automatic" | "default" | "optional" | "reference";

function suggestedName(repository: string) {
  const raw = (repository.split("/").at(-1) ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^[^a-z]+|-+$/g, "")
    .slice(0, 32)
    .replace(/-+$/, "");
  return deploymentName.safeParse(raw).success ? raw : undefined;
}

/** One-screen view of an analysed revision. Additive: it never replaces the raw review fields. */
export function deploymentSummary(
  inspection: Inspection,
  options: { configured?: string[]; storage?: DiskStatus } = {},
) {
  const name = suggestedName(inspection.repository);
  const compose = "compose" in inspection ? inspection.compose : undefined;
  const review = inspection.review;
  const selection = "selection" in inspection ? inspection.selection : undefined;
  const project = {
    repository: inspection.repository,
    reference: inspection.reference,
    commit: inspection.commit,
    file: inspection.file,
    files: inspection.files,
    fileReason: selection?.reason ?? null,
    ambiguousFile: selection?.ambiguous ?? false,
    name: name ?? null,
    hostname: name ? name + ".home.arpa" : null,
  };
  if (!review || !compose)
    return { version: 1 as const, project, blockers: review?.blockers ?? [], ready: false };
  const plan = compose.plan;
  const web = plan.web ?? compose.entries[0] ?? null;
  const configured = options.configured ? new Set(options.configured) : undefined;
  const managedKeys = new Set(
    [plan.origins, plan.proxy?.key, plan.proxy?.gateway].filter((k): k is string => !!k),
  );
  const variables = review.variables.map((v: Variable) => {
    const automatic = Boolean(v.input?.automatic) || managedKeys.has(v.name);
    const fallback = "fallback" in v && typeof v.fallback === "string" ? v.fallback : undefined;
    const isConfigured = configured?.has(v.name) ?? false;
    const category: VariableCategory = v.uses.includes(documentary)
      ? "reference"
      : automatic
        ? "automatic"
        : v.required && !isConfigured
          ? "required"
          : fallback !== undefined || (v.input?.default ?? "") !== ""
            ? "default"
            : "optional";
    return {
      key: v.name,
      category,
      required: v.required,
      automatic: automatic ? (v.input?.automatic ?? "managed") : null,
      default: fallback ?? v.input?.default ?? null,
      type: v.input?.kind ?? (v.secret ? "secret" : "text"),
      sensitive:
        v.secret || v.input?.kind === "secret" || v.input?.kind === "password" || !!v.input?.automatic,
      configured: isConfigured,
      services: v.uses.filter((u) => u !== documentary),
      label: v.input?.label ?? null,
      help: v.input?.help ?? null,
      group: v.input?.group ?? null,
    };
  });
  const persistent = [...new Set(review.volumes.map((m) => m.source))];
  const temporary = [...new Set(compose.temporary.map((m) => m.source))];
  const folder = name ?? null;
  const disk = options.storage;
  const diskReady = disk?.state === "operativo";
  const storage = {
    required: persistent.length > 0,
    root: storageRoot,
    folder,
    volumes: persistent.map((source) => ({
      name: source,
      services: [...new Set(review.volumes.filter((m) => m.source === source).map((m) => m.service))],
      targets: [...new Set(review.volumes.filter((m) => m.source === source).map((m) => m.target))],
      path: folder ? storageRoot + "/" + folder + "/" + source : null,
      owner: plan.owners[source] ?? null,
    })),
    temporary,
    disk: disk
      ? {
          state: disk.state,
          uuid: disk.uuid ?? null,
          free: disk.free ?? null,
          total: disk.total ?? null,
          ready: diskReady,
        }
      : null,
    blocked:
      persistent.length > 0 && disk && !diskReady
        ? "Conecta y verifica el disco TerraMaster antes de desplegar. No se usará el disco interno."
        : null,
  };
  const needs = variables.filter((v) => v.category === "required").map((v) => v.key);
  const declared = compose.automatic;
  return {
    version: 1 as const,
    project,
    web: {
      kind: web ? ("web" as const) : ("worker" as const),
      entry: web,
      candidates: compose.entries,
      fixed: Boolean(plan.web),
    },
    storage,
    variables: {
      intervention: needs,
      automatic: variables.filter((v) => v.category === "automatic").map((v) => v.key),
      items: variables,
    },
    update: configured
      ? {
          newRequired: needs,
          kept: variables.filter((v) => v.configured).map((v) => v.key),
        }
      : null,
    advanced: {
      profiles: compose.profiles,
      requiredProfiles: plan.profiles,
      tasks: compose.tasks,
      services: review.services.map((s) => s.name),
      entries: compose.entries,
      migrations: plan.migrationCheck?.task ?? null,
      postgres: plan.postgres?.service ?? null,
    },
    contract: {
      declared,
      version: declared ? (plan.version ?? 1) : null,
      supported: contractVersion,
    },
    blockers: review.blockers,
    ready: !review.blockers.length && !needs.length && !storage.blocked,
  };
}

const placeholder =
  /^(?:change[-_ ]?me|changeme|example|placeholder|secret|password|todo|tbd|xxx+|\*+|<[^>]*>|your[-_].*|replace[-_ ]?me.*)$/i;

/** Parses pasted `.env` text. Skipped lines never echo their value. */
export function parseEnvText(text: string) {
  const values: Record<string, string> = {};
  const skipped: { line: number; key?: string; reason: string }[] = [];
  const lines = text.split(/\r?\n/);
  if (lines.length > 400) throw Error("El texto tiene demasiadas líneas.");
  for (const [index, row] of lines.entries()) {
    const line = index + 1;
    const trimmed = row.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    const key = match?.[1];
    const reason = key ? envProblem(key, match?.[2] ?? "") : "Formato CLAVE=VALOR no reconocido.";
    if (typeof reason === "string") skipped.push({ line, key, reason });
    else if (key) values[key] = reason.value;
  }
  if (Object.keys(values).length > 48) throw Error("Se admiten como máximo 48 variables.");
  return { values, skipped };
}
function envProblem(key: string, raw: string): string | { value: string } {
  if (!runtimeKey.safeParse(key).success) return "Clave no permitida.";
  const quote = raw[0];
  const quoted = quote === '"' || quote === "'";
  if (quoted && (raw.length < 2 || !raw.endsWith(quote))) return "Comillas sin cerrar.";
  const value = quoted ? raw.slice(1, -1) : raw.replace(/\s+#.*$/, "");
  if (!value) return "Sin valor.";
  if (value.length > 2048 || value.includes("\0")) return "Valor demasiado largo o no admitido.";
  if (placeholder.test(value)) return "Parece un valor de ejemplo. Escribe el real.";
  if (value.includes("@secret:")) return "Ese marcador está reservado.";
  return { value };
}
