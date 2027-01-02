import { useEffect, useState } from "react";
import { type Activity, api } from "../services/api";

/** Consecutive repeats of the same event by the same user are shown once with a counter. */
export function collapseActivity(items: Activity[]) {
  const rows: (Activity & { count: number; first: string })[] = [];
  for (const item of items) {
    const last = rows.at(-1);
    if (last && last.event === item.event && last.actor === item.actor) {
      last.count += 1;
      last.first = item.at;
    } else rows.push({ ...item, count: 1, first: item.at });
  }
  return rows;
}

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
          {collapseActivity(items).map((item) => (
            <tr key={item.id}>
              <td>
                {new Date(item.at).toLocaleString("es")}
                {item.count > 1 && (
                  <small className="activity-since">
                    {" "}
                    desde {new Date(item.first).toLocaleString("es")}
                  </small>
                )}
              </td>
              <td>
                {item.event}
                {item.count > 1 && <b className="activity-count"> ×{item.count}</b>}
              </td>
              <td>{item.actor ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
