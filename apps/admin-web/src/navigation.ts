/**
 * Resolves the section requested by the current address. Only known section ids are honoured, so a
 * crafted link can never redirect outside the panel: there is no free-form return URL.
 * Accepted forms: "#respaldos", "#dominios?project=x" and the same-origin path "/respaldos".
 */
export function requestedSection<T extends string>(
  location: { pathname: string; hash: string },
  known: readonly T[],
): T | undefined {
  const fromHash = location.hash.replace(/^#/, "").split("?")[0] ?? "";
  if (fromHash) return known.find((id) => id === fromHash);
  const path = location.pathname;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("\\") || path.includes(":"))
    return undefined;
  const segment = path.split("/")[1] ?? "";
  return known.find((id) => id === segment);
}
