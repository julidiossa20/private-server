import { posix } from "node:path";
import { variableName } from "../secrets.js";

type Dict = Record<string, unknown>;
function object(value: unknown): Dict {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Dict) : {};
}
function strings(value: unknown) {
  return Array.isArray(value) ? value.map(String) : Object.keys(object(value));
}
export function analyzeServices(entries: [string, Dict][]) {
  const fields = new Map<
    string,
    { name: string; required: boolean; secret: boolean; fallback?: string; uses: string[] }
  >();
  const volumes: { service: string; source: string; target: string; kind: string }[] = [];
  const bindings: Record<string, Record<string, string>> = Object.create(null);
  const details = entries.map(([service, d]) => {
    const names: Record<string, string> = Object.create(null);
    function add(name: string, phase: string, required: boolean, fallback?: string, sensitive = false) {
      if (!variableName.safeParse(name).success) return;
      const field = fields.get(name) ?? {
        name,
        required: false,
        secret: false,
        uses: [] as string[],
        fallback: undefined,
      };
      field.required ||= required;
      field.secret ||=
        sensitive || /SECRET|TOKEN|PASSWORD|PASSWD|KEY|CREDENTIAL|DATABASE_URL|DSN|AUTH/i.test(name);
      if (field.secret) delete field.fallback;
      else if (fallback && /^[\w./:-]{1,80}$/.test(fallback)) field.fallback = fallback;
      const use = service + " · " + phase;
      if (!field.uses.includes(use)) field.uses.push(use);
      fields.set(name, field);
    }
    function scan(v: unknown, phase: string, sensitive = false) {
      if (typeof v === "string") {
        for (const m of v.matchAll(/(?<!\$)\$(?:\{([A-Z_]\w*)(:?[-?+])?([^{}]*)\}|([A-Z_]\w*))/g)) {
          const op = m[2] ?? "";
          add(
            m[1] ?? m[4] ?? "",
            phase,
            !op || op.endsWith("?"),
            op.endsWith("-") ? m[3] : undefined,
            sensitive,
          );
        }
      } else for (const val of Object.values(object(v))) scan(val, phase, sensitive);
    }
    const env = Array.isArray(d.environment)
      ? Object.fromEntries(
          d.environment.map((x) => {
            const [key, ...rest] = String(x).split("=");
            return [key, rest.length ? rest.join("=") : null];
          }),
        )
      : object(d.environment);
    for (const [key, value] of Object.entries(env)) {
      const match =
        typeof value === "string" ? /^\$\{([A-Z_]\w*)(?::?[-?][^{}]*)?\}$/.exec(value) : null;
      if (value == null || value === "") add(key, "ejecución", true);
      else scan(value, "ejecución", /SECRET|PASSWORD|TOKEN|KEY|URL|DSN/i.test(key));
      if (variableName.safeParse(key).success && (value == null || value === "" || match?.[1] === key))
        names[key] = key;
    }
    bindings[service] = names;
    const build = object(d.build);
    scan(build.args, "compilación");
    for (const arg of strings(build.args)) {
      const key = arg.split("=")[0];
      if (key && /TOKEN|PASSWORD|SECRET|KEY|CREDENTIAL/i.test(key))
        add(key, "compilación", true, undefined, true);
    }
    for (const [key, v] of Object.entries(object(build.args)))
      if (v == null) add(key, "compilación", true);
    for (const [key, v] of Object.entries(d))
      if (key !== "environment" && key !== "build") scan(v, "configuración");
    for (const v of Array.isArray(d.volumes) ? d.volumes : []) {
      const parts = typeof v === "string" ? v.split(":") : [];
      const source = String(object(v).source ?? (parts.length > 1 ? parts[0] : ""));
      const target = String(object(v).target ?? (parts.length > 1 ? parts[1] : (parts[0] ?? "")));
      const kind = String(
        object(v).type ?? (!source ? "anonymous" : /^[a-z0-9_-]+$/i.test(source) ? "volume" : "bind"),
      );
      volumes.push({
        service,
        source: source.includes("$") ? "Variable" : source,
        target: target.includes("$") ? "Variable" : target,
        kind,
      });
    }
    const relative = (path: unknown) =>
      typeof path === "string" &&
      /^[a-z0-9._/-]{1,160}$/i.test(path) &&
      !path.startsWith("/") &&
      !path.split("/").includes("..")
        ? path
        : undefined;
    return {
      service,
      context: relative(typeof d.build === "string" ? d.build : build.context),
      dockerfile: relative(build.dockerfile ?? (d.build ? "Dockerfile" : undefined)),
      args: strings(build.args).map((k) => k.split("=")[0]),
      ports: strings(d.ports).map((v) => v.split(":").at(-1)),
      dependsOn: strings(d.depends_on),
      networks: strings(d.networks),
      healthcheck: Boolean(d.healthcheck),
      database: typeof d.image === "string" && /^(?:docker.io\/(?:library\/)?)?postgres:/.test(d.image),
    };
  });
  return { variables: [...fields.values()], volumes, details, bindings };
}

export function inventory(paths: string[]) {
  return {
    documentation: paths.filter((p) =>
      /^(readme|deploy|install|deployment)([.-].*)?$/i.test(posix.basename(p)),
    ),
    dockerfiles: paths.filter((p) => /^dockerfile([.-].*)?$/i.test(posix.basename(p))),
    examples: paths.filter((p) => /\.env\.(example|sample|template)$/i.test(p)),
  };
}
