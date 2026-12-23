import { LockKeyhole, Server } from "lucide-react";
import { type FormEvent, useState } from "react";
import { api, type Session } from "../services/api";

export function Login({ onLogin }: { onLogin: (session: Session) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    setBusy(true);
    setError("");
    try {
      onLogin(
        await api<Session>("/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: values.get("username"), password: values.get("password") }),
        }),
      );
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "No se pudo iniciar sesión.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="login-page">
      <section className="login-card">
        <div className="brand login-brand">
          <Server size={32} />
          <span>
            <b>Private Server</b>
            <small>Infraestructura privada</small>
          </span>
        </div>
        <h1>Iniciar sesión</h1>
        <form onSubmit={submit}>
          <label>
            Usuario
            <input autoComplete="username" name="username" required maxLength={32} />
          </label>
          <label>
            Contraseña
            <input
              autoComplete="current-password"
              name="password"
              type="password"
              required
              maxLength={256}
            />
          </label>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          <button className="primary" type="submit" disabled={busy}>
            <LockKeyhole size={17} />
            {busy ? "Verificando…" : "Entrar al panel"}
          </button>
        </form>
      </section>
    </main>
  );
}
