import { useEffect, useState } from "react";
import { type Activity, api } from "../services/api";

export function ActivityView() {
  const [items, setItems] = useState<Activity[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    void api<Activity[]>("/activity", { signal: controller.signal })
      .then(setItems)
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : "Actividad no disponible.");
      });
    return () => controller.abort();
  }, []);
  if (error)
    return (
      <p role="alert" className="error">
        {error}
      </p>
    );
  if (!items) return <p role="status">Cargando actividad…</p>;
  if (!items.length) return <p>La actividad registrada aparecerá aquí.</p>;
  return (
    <div className="table-box">
      <table>
        <thead>
          <tr>
            <th>Fecha</th>
            <th>Operación</th>
            <th>Usuario</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id}>
              <td>{new Date(item.at).toLocaleString("es")}</td>
              <td>{item.event}</td>
              <td>{item.actor ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
