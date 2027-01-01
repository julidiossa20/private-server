export type FieldErrors = Record<string, string>;
const namePattern = /^[a-z][a-z0-9-]{1,30}[a-z0-9]$/;
const invalidName =
  "Usa de 3 a 32 caracteres. Empieza con una letra minúscula, usa letras minúsculas, números o guiones y termina con una letra o un número.";
export function repositoryErrors(url: string, revision: string): FieldErrors {
  const errors: FieldErrors = {};
  try {
    const repo = new URL(url);
    if (
      url.length > 512 ||
      repo.protocol !== "https:" ||
      repo.host !== "github.com" ||
      repo.username ||
      repo.password ||
      repo.search ||
      repo.hash ||
      !/^\/[a-z\d](?:[a-z\d-]{0,37}[a-z\d])?\/[a-z\d_.-]{1,100}(?:\/tree\/.+)?\/?$/i.test(repo.pathname)
    )
      errors.url =
        "Usa una URL pública de GitHub con propietario y repositorio, sin credenciales ni parámetros.";
  } catch {
    errors.url = url.trim()
      ? "Indica una dirección HTTPS válida de GitHub."
      : "Introduce la URL del repositorio.";
  }
  if (
    revision &&
    (!/^[a-z\d][a-z\d._/-]{0,127}$/i.test(revision) ||
      revision.includes("..") ||
      revision
        .split("/")
        .some((part) => !part || part.startsWith(".") || part.endsWith(".") || part.endsWith(".lock")))
  )
    errors.revision =
      "Indica una rama válida o el identificador de un commit. Puedes dejar este campo vacío para usar la rama predeterminada.";
  return errors;
}

type Configuration = {
  name: string;
  variables: { name: string; required: boolean }[];
  scope: string;
  extra: { name: string; service: string }[];
  values: Record<string, string>;
};
export function configurationErrors({
  name,
  variables,
  scope,
  extra,
  values,
}: Configuration): FieldErrors {
  const errors: FieldErrors = {};
  if (!namePattern.test(name)) errors.name = name ? invalidName : "Indica el nombre del proyecto.";
  function check(key: string, required: boolean) {
    const value = values[key];
    if (required && !scope && !value?.trim())
      errors["values." + key] = "Completa esta variable para poder desplegar.";
    else if (value && (value.length > 2048 || /[\0\n\r]/.test(value)))
      errors["values." + key] = "Introduce un valor en una sola línea de hasta 2048 caracteres.";
  }
  for (const variable of variables) check(variable.name, variable.required);
  for (const [index, row] of extra.entries()) {
    const key = "extra." + index + ".name";
    if (!row.service) errors["extra." + index + ".service"] = "Selecciona un servicio.";
    if (!/^[A-Z_][A-Z0-9_]{0,95}$/.test(row.name))
      errors[key] = "Usa letras mayúsculas, números o guion bajo. No empieces con un número.";
    else if (
      variables.some((v) => v.name === row.name) ||
      extra.filter((r) => r.name === row.name).length > 1
    )
      errors[key] = "Este nombre de variable ya existe.";
    else check(row.name, true);
  }
  return errors;
}
export function storageErrors(folder: string, uuid: string, state?: string): FieldErrors {
  const errors: FieldErrors = {};
  if (!uuid || state !== "operativo")
    errors.expectedUuid =
      "Selecciona un disco registrado y operativo. Comprueba el montaje y el espacio disponible.";
  if (!namePattern.test(folder))
    errors.folder = folder ? invalidName : "Indica una carpeta para los datos de este proyecto.";
  return errors;
}

const privateDomain = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:lan|home\.arpa|internal)$/;
/** Private HTTPS name for a new installation; the panel's own names stay reserved. */
export function hostnameError(host: string): string | undefined {
  if (!host) return "Escribe el dominio privado, por ejemplo galeria.home.arpa.";
  if (!privateDomain.test(host) || host.length > 180)
    return "Usa un dominio privado terminado en .home.arpa, .lan o .internal, por ejemplo galeria.home.arpa.";
  if (/^private-server\./.test(host)) return "Ese dominio pertenece al panel. Elige otro nombre.";
  return undefined;
}

type Field = { name: string; secret: boolean; input?: { group?: string } };
/** Groups (for example the initial account) are filled completely or left empty. */
export function groupErrors(fields: Field[], values: Record<string, string>): FieldErrors {
  const errors: FieldErrors = {};
  const grouped = fields.filter((field) => field.input?.group);
  for (const field of grouped)
    if (
      !values[field.name]?.trim() &&
      grouped.some((other) => other.input?.group === field.input?.group && values[other.name]?.trim())
    )
      errors["values." + field.name] = "Completa todos los datos de este grupo o deja todos en blanco.";
  return errors;
}
