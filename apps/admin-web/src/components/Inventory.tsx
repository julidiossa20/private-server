import "./inventory.css";
export function Status({ state, children }: { state: string; children: React.ReactNode }) {
  return (
    <span className="ps-badge" data-state={state}>
      {children}
    </span>
  );
}
export function InventoryRow({
  selected,
  select,
  children,
}: {
  selected: boolean;
  select: () => void;
  children: React.ReactNode;
}) {
  return (
    <button type="button" className="ps-row" aria-pressed={selected} onClick={select}>
      {children}
    </button>
  );
}
