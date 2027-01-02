import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

// Shared between the administrative API (unprivileged) and the root updater worker.
export const updaterRoot = "/var/lib/private-server-updater";
export const updaterConfigFile = "/etc/private-server/updater.json";
export const installSettingsFile = "/etc/private-server/install.env";
export const platformRoot = "/srv/private-server";
export const activeMarker = "active";

export const commitSha = z.string().regex(/^[a-f0-9]{40}$/);
export const repositorySlug = z
  .string()
  .regex(/^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/)
  .refine((value) => !value.includes(".."));
export const branchName = z
  .string()
  .regex(/^[A-Za-z0-9._/-]{1,100}$/)
  .refine((value) => !value.includes("..") && !value.startsWith("/") && !value.endsWith("/"));

export const updaterConfig = z.strictObject({
  repository: repositorySlug,
  branch: branchName,
  // Optional read-only GitHub token (root:root 0600) for private repositories or higher rate limits.
  tokenFile: z
    .string()
    .regex(/^\/etc\/private-server\/[A-Za-z0-9._-]+$/)
    .optional(),
  // "gh" additionally runs `gh attestation verify` against the build provenance published by CI.
  attestation: z.enum(["off", "gh"]).optional(),
  // "auto" (default) installs the CI package when it exists and otherwise builds the branch code
  // on this server inside a throwaway container. "ci" only accepts packages published by CI.
  build: z.enum(["auto", "ci"]).optional(),
});
export type UpdaterConfig = z.infer<typeof updaterConfig>;
export type PackageOrigin = "ci" | "server";

export const releaseInfo = z.object({
  repository: repositorySlug,
  branch: branchName,
  commit: commitSha,
  version: z.string().max(40),
  builtAt: z.string().max(40),
  source: z.enum(["ci", "manual", "server"]),
});
export type ReleaseInfo = z.infer<typeof releaseInfo>;

export const releaseManifest = z.strictObject({
  schema: z.literal(1),
  repository: repositorySlug,
  branch: branchName,
  commit: commitSha,
  version: z.string().max(40),
  builtAt: z.string().max(40),
  node: z.string().regex(/^24\.\d+\.\d+$/),
  artifact: z.strictObject({
    name: z.string().regex(/^private-server-[a-f0-9]{40}\.tar\.gz$/),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
    size: z
      .int()
      .positive()
      .max(512 * 1024 * 1024),
  }),
});
export type ReleaseManifest = z.infer<typeof releaseManifest>;

export const updateRequest = z
  .strictObject({
    id: z.uuid(),
    action: z.enum(["check", "update"]),
    requestedBy: z.string().regex(/^[a-z][a-z0-9_-]{2,31}$/),
    at: z.string().max(40),
    revision: commitSha.optional(),
  })
  .refine((value) => value.action === "check" || value.revision !== undefined);
export type UpdateRequest = z.infer<typeof updateRequest>;

export const stepIds = [
  "resolve",
  "download",
  "build",
  "verify",
  "preflight",
  "backup",
  "install",
  "health",
  "recovery",
] as const;
export type StepId = (typeof stepIds)[number];
export const stepLabels: Record<StepId, string> = {
  resolve: "Consultar el origen autorizado en GitHub",
  download: "Descargar el paquete de CI o el código de la rama",
  build: "Compilar el paquete en el servidor si CI no lo publicó",
  verify: "Verificar integridad y procedencia",
  preflight: "Comprobar espacio y operaciones en curso",
  backup: "Proteger el estado administrativo",
  install: "Instalar y reiniciar los servicios de Private Server",
  health: "Comprobar salud y revisión activa",
  recovery: "Recuperar la revisión anterior",
};

export type StepState = "pending" | "running" | "done" | "failed" | "skipped";
export type UpdateStep = { id: StepId; label: string; state: StepState; detail?: string; at?: string };
export type Change = { sha: string; title: string; author: string; date: string };
export type Availability = {
  checkedAt: string;
  branch: string;
  headCommit: string;
  commit?: string;
  version?: string;
  publishedAt?: string;
  artifact?: { name: string; size: number; sha256: string };
  comparison: "ahead" | "identical" | "behind" | "diverged" | "unknown";
  totalChanges: number;
  changes: Change[];
  packageReady: boolean;
  /** Where the package comes from: published by CI or built on this server from the branch code. */
  origin?: PackageOrigin;
  message?: string;
};
export type Operation = {
  id: string;
  action: "check" | "update";
  requestedBy: string;
  startedAt: string;
  finishedAt?: string;
  from?: string;
  to?: string;
  steps: UpdateStep[];
  result?: "succeeded" | "failed" | "recovered" | "recovery-failed" | "interrupted";
  error?: string;
  recovery?: { state: "done" | "failed"; detail: string; databaseRestored: boolean };
  /** Secondary housekeeping that failed after a successful update; the update stays valid. */
  cleanupWarning?: string;
  log: string[];
};
export type UpdaterStatus = {
  state: "idle" | "checking" | "updating" | "recovering";
  pid?: number;
  bootId?: string;
  updatedAt: string;
  operation?: Operation;
  available?: Availability;
  lastCheck?: { at: string; ok: boolean; error?: string };
};
export type HistoryEntry = {
  id: string;
  requestedBy: string;
  startedAt: string;
  finishedAt: string;
  from?: string;
  to?: string;
  result: NonNullable<Operation["result"]>;
  error?: string;
  recovery?: Operation["recovery"];
};

export function createSteps(action: "check" | "update"): UpdateStep[] {
  const ids: StepId[] = action === "check" ? ["resolve"] : stepIds.filter((id) => id !== "recovery");
  return ids.map((id) => ({ id, label: stepLabels[id], state: "pending" }));
}

/** GitHub release for a given commit, accepted only when CI (github-actions[bot]) published it. */
export function selectReleaseAssets(release: unknown, commit: string) {
  const parsed = z
    .object({
      tag_name: z.string(),
      draft: z.boolean(),
      published_at: z.string().nullable(),
      author: z.object({ login: z.string() }).nullable(),
      assets: z.array(
        z.object({
          id: z.int(),
          name: z.string(),
          size: z.int(),
          state: z.string(),
          digest: z.string().nullable().optional(),
        }),
      ),
    })
    .safeParse(release);
  if (!parsed.success) throw Error("La respuesta de la publicación no es válida.");
  const value = parsed.data;
  if (value.tag_name !== "build-" + commit || value.draft)
    throw Error("La publicación no corresponde a la revisión solicitada.");
  if (value.author?.login !== "github-actions[bot]")
    throw Error("La publicación no la generó el flujo de integración continua.");
  const find = (name: string) => {
    const asset = value.assets.find((item) => item.name === name && item.state === "uploaded");
    if (!asset) throw Error("Falta el archivo " + name + " en la publicación.");
    return asset;
  };
  return {
    publishedAt: value.published_at ?? "",
    manifest: find("release-manifest.json"),
    bundle: find("private-server-" + commit + ".tar.gz"),
  };
}

export function checkManifest(
  manifest: unknown,
  config: Pick<UpdaterConfig, "repository" | "branch">,
  commit: string,
  bundle: { name: string; size: number; digest?: string | null },
) {
  const parsed = releaseManifest.safeParse(manifest);
  if (!parsed.success) throw Error("El manifiesto de la publicación no es válido.");
  const value = parsed.data;
  if (
    value.repository.toLowerCase() !== config.repository.toLowerCase() ||
    value.branch !== config.branch
  )
    throw Error("El manifiesto procede de otro repositorio o rama.");
  if (value.commit !== commit) throw Error("El manifiesto corresponde a otra revisión.");
  if (value.artifact.name !== bundle.name || value.artifact.size !== bundle.size)
    throw Error("El paquete publicado no coincide con el manifiesto.");
  if (bundle.digest && bundle.digest !== "sha256:" + value.artifact.sha256)
    throw Error("La huella registrada por GitHub no coincide con el manifiesto.");
  return value;
}

export const serverBuildImage = "node:24-bookworm-slim";

/**
 * `docker run` arguments that build the platform bundle from the extracted branch code. The
 * container only sees the source and output folders, has no capabilities and is removed at the end.
 */
export function serverBuildArgs(input: {
  name: string;
  source: string;
  output: string;
  repository: string;
  branch: string;
  commit: string;
}) {
  const env = {
    HOME: "/tmp/build-home",
    npm_config_cache: "/tmp/npm-cache",
    npm_config_update_notifier: "false",
    npm_config_fund: "false",
    npm_config_audit: "false",
    RELEASE_REPOSITORY: repositorySlug.parse(input.repository),
    RELEASE_BRANCH: branchName.parse(input.branch),
    RELEASE_COMMIT: commitSha.parse(input.commit),
    RELEASE_SOURCE: "server",
  };
  return [
    "run",
    "--rm",
    "--name",
    input.name,
    "--pull=missing",
    "--cap-drop=ALL",
    "--security-opt=no-new-privileges",
    "--memory=3g",
    "--pids-limit=1024",
    ...Object.entries(env).flatMap(([key, value]) => ["--env", key + "=" + value]),
    "--volume",
    input.source + ":/src",
    "--volume",
    input.output + ":/out",
    "--workdir",
    "/src",
    serverBuildImage,
    "bash",
    "-euo",
    "pipefail",
    "-c",
    "npm ci && bash scripts/install/build-bundle.sh /out",
  ];
}

/** Rejects archive members that could escape the extraction directory or are not plain files. */
export function unsafeArchiveEntries(names: string[], verbose: string[]) {
  const problems: string[] = [];
  for (const name of names) {
    const clean = name.replace(/^\.\//, "");
    if (name.startsWith("/") || clean.split("/").includes("..") || name.includes("\\"))
      problems.push(name);
  }
  for (const line of verbose) {
    if (line && !["-", "d"].includes(line[0] ?? "")) problems.push(line);
  }
  return problems;
}

export function summarizeComparison(
  compare: unknown,
): Pick<Availability, "comparison" | "totalChanges" | "changes"> {
  const parsed = z
    .object({
      status: z.enum(["ahead", "identical", "behind", "diverged"]),
      ahead_by: z.int(),
      commits: z.array(
        z.object({
          sha: z.string(),
          commit: z.object({
            message: z.string(),
            author: z.object({ name: z.string(), date: z.string() }).nullable(),
          }),
        }),
      ),
    })
    .safeParse(compare);
  if (!parsed.success) return { comparison: "unknown", totalChanges: 0, changes: [] };
  const { status, ahead_by, commits } = parsed.data;
  return {
    comparison: status,
    totalChanges: ahead_by,
    changes: commits
      .slice(-50)
      .reverse()
      .map((item) => ({
        sha: item.sha,
        title: (item.commit.message.split("\n")[0] ?? "").slice(0, 160),
        author: item.commit.author?.name ?? "",
        date: item.commit.author?.date ?? "",
      })),
  };
}

/**
 * Reply of the executor's `/operations/active`. Only a well-formed 200 answer counts as
 * confirmed state; anything else blocks the update instead of meaning "nothing running".
 */
export function executorBlockers(status: number, raw: string) {
  let body: unknown = null;
  try {
    body = JSON.parse(raw);
  } catch {
    // Reported below as an unconfirmed state.
  }
  const parsed =
    status === 200
      ? z.object({ operations: z.array(z.string().max(200)).max(100) }).safeParse(body)
      : undefined;
  if (!parsed?.success)
    throw Error(
      "El ejecutor no confirmó sus operaciones en curso (respuesta " +
        status +
        "). La actualización se bloquea por seguridad; vuelve a intentarlo en unos minutos.",
    );
  return parsed.data.operations;
}

export function parseInstallSettings(raw: string) {
  const values = Object.fromEntries(
    raw
      .split("\n")
      .map((line) => line.match(/^([A-Z_]+)=(.*)$/))
      .filter((match): match is RegExpMatchArray => Boolean(match))
      .map((match) => [match[1], match[2]]),
  );
  return z
    .strictObject({
      PRIVATE_SERVER_HOST: z.string().regex(/^[a-z0-9][a-z0-9.-]*$/),
      PRIVATE_SERVER_IP: z.ipv4(),
      PRIVATE_SERVER_LAN: z.cidrv4(),
      PRIVATE_SERVER_VPN: z.cidrv4(),
    })
    .parse(values);
}

/** A status saved as busy only counts while its worker process from this boot is still alive. */
export function isRunning(
  status: UpdaterStatus | undefined,
  alive: (pid: number) => boolean,
  boot: string,
) {
  return Boolean(
    status && status.state !== "idle" && status.pid && status.bootId === boot && alive(status.pid),
  );
}

/** The root worker writes this marker (pid + boot) while it may replace the platform. */
export function updateInProgress(marker = join(updaterRoot, activeMarker)) {
  try {
    const value = JSON.parse(readFileSync(marker, "utf8")) as { pid?: unknown; bootId?: unknown };
    const boot = readFileSync("/proc/sys/kernel/random/boot_id", "utf8").trim();
    return typeof value.pid === "number" && value.bootId === boot && existsSync("/proc/" + value.pid);
  } catch {
    return false;
  }
}
