export type Session = { username: string; csrf: string };
export type Activity = { id: number; at: string; event: string; actor: string | null };
export type Host = {
  hostname: string;
  os: string;
  kernel: string;
  uptime: number;
  processor: string | null;
  cores: number;
  cpuUsage: number | null;
  memory: { total: number; available: number | null };
  swap: { total: number | null; free: number | null } | null;
  disk: { total: number; free: number } | null;
  temperatures: { type: string; celsius: number }[];
  services: { docker: string; nginx: string; ssh: string; executor?: string; updater?: string };
};

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly field?: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, options?: RequestInit): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...options,
    credentials: "same-origin",
    cache: "no-store",
  });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => undefined);
  // Any expired session sends the user back to the login form; the server stays the authority.
  if (response.status === 401 && path !== "/login" && path !== "/session")
    window.dispatchEvent(new Event("session-expired"));
  if (!response.ok)
    throw new ApiError(response.status, body?.error ?? "No se pudo conectar al panel.", body?.field);
  return body as T;
}
