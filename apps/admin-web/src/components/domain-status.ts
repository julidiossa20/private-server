export function dnsState(addresses: string[] | undefined, ip: string) {
  if (!addresses?.length || !ip) return "Sin resolución confirmada";
  return addresses.every((value) => value === ip)
    ? "Resuelve a la IP del servidor"
    : "Dirección distinta";
}
export function applicationResponse(code?: number | null) {
  if (!code) return "Sin verificar";
  return (
    "HTTP " +
    code +
    (code >= 500
      ? " · Aplicación sin respuesta válida"
      : code >= 400
        ? " · Acceso restringido o ruta no disponible"
        : " · Respuesta recibida")
  );
}
