export type InputGuide = {
  label: string;
  help: string;
  example?: string;
  kind: string;
  automatic?: string;
  options?: string[];
  default?: string;
  group?: string;
  min?: number;
  max?: number;
};
type Variable = { name: string; secret: boolean; required: boolean; uses: string[]; input?: InputGuide };
export function guide(v: Variable): InputGuide {
  if (v.input) return v.input;
  const key = v.name;
  const hint = (
    label: string,
    help: string,
    example: string,
    kind = "text",
    min?: number,
    max?: number,
  ) => ({ label, help, example, kind, min, max });
  if (/_ISSUER$/.test(key))
    return hint(
      "Emisor de los tokens",
      "Identifica al servidor de autenticación. Debe coincidir con el emisor de tu API.",
      "galeria-api",
    );
  if (/_AUDIENCE$/.test(key))
    return hint(
      "Destinatario de los tokens",
      "Identifica al cliente que puede usar los tokens.",
      "galeria-web",
    );
  if (/POOL_MAX/.test(key))
    return hint(
      "Conexiones por proceso",
      "Máximo de conexiones simultáneas a PostgreSQL por proceso.",
      "10",
      "number",
      1,
      100,
    );
  if (/ACCESS_TTL_SECONDS$/.test(key))
    return hint(
      "Duración del acceso",
      "Segundos de vigencia del token de acceso.",
      "300",
      "number",
      1,
      900,
    );
  if (/REFRESH_TTL_SECONDS$/.test(key))
    return hint(
      "Duración de la sesión",
      "Segundos durante los que se puede renovar la sesión.",
      "2592000",
      "number",
      1,
      7776000,
    );
  if (/_ORIGINS$/.test(key))
    return hint(
      "Orígenes HTTPS adicionales",
      "Escribe orígenes HTTPS exactos separados por coma, sin rutas ni comodines.",
      "https://localhost",
      "origins",
    );
  if (/_ENABLED$/.test(key))
    return hint(
      "Activar " +
        key
          .replace(/_ENABLED$/, "")
          .toLowerCase()
          .replaceAll("_", " "),
      "1 activa la opción y 0 la desactiva.",
      "0",
      "flag",
    );
  if (/_MAX_BYTES$|_QUOTA_BYTES$/.test(key))
    return hint(
      (key.includes("QUOTA") ? "Cuota total" : "Tamaño máximo por archivo") +
        " de " +
        key.split("_")[0]?.toLowerCase(),
      "Límite en bytes. Elige un valor que permita el espacio reservado.",
      "104857600",
      "number",
      1,
    );
  if (/_PAGES$|_SECONDS$|_CONCURRENCY$/.test(key))
    return hint(
      /OCR/.test(key)
        ? "Páginas para OCR"
        : key.endsWith("PAGES")
          ? "Páginas de vista previa"
          : key.endsWith("SECONDS")
            ? "Tiempo de procesamiento"
            : "Tareas simultáneas",
      key.endsWith("SECONDS") ? "Límite en segundos por tarea." : "Número entero positivo por proceso.",
      key.endsWith("SECONDS") ? "150" : "2",
      "number",
      1,
    );
  if (/PASSWORD|SECRET/.test(key))
    return hint(
      "Credencial de " + v.uses.join(", "),
      "Usa una credencial propia para este servicio. Se guarda en el servidor.",
      "Valor protegido",
      "password",
    );
  return hint(
    key.toLowerCase().replaceAll("_", " "),
    "Valor declarado en Compose para " +
      v.uses.join(", ") +
      ". Revisa el formato indicado por el proyecto.",
    v.secret ? "Configuración protegida" : "valor personalizado",
  );
}
