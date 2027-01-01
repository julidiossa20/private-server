import { AlertCircle } from "lucide-react";
import { type RefObject, useCallback, useRef, useState } from "react";

export type FieldErrors = Record<string, string>;

/**
 * Per-field validation for panel forms: each message says what is wrong and what to do.
 * Controls are found by their `name` inside the form, so the first invalid one gets the focus.
 */
export function useFieldErrors<T extends HTMLElement = HTMLFormElement>() {
  const [errors, setErrors] = useState<FieldErrors>({});
  const form = useRef<T>(null);
  const focus = useCallback((name: string) => {
    const element = form.current?.querySelector<HTMLElement>(`[name="${CSS.escape(name)}"]`);
    element?.focus();
    element?.scrollIntoView?.({ block: "center", behavior: "smooth" });
  }, []);
  /** Shows the messages and moves the focus to the first problem. Returns true when valid. */
  const report = useCallback(
    (next: FieldErrors) => {
      setErrors(next);
      const first = Object.keys(next)[0];
      if (first) requestAnimationFrame(() => focus(first));
      return !first;
    },
    [focus],
  );
  const clear = useCallback(
    (name: string) =>
      setErrors((current) => {
        if (!(name in current)) return current;
        const { [name]: _removed, ...rest } = current;
        return rest;
      }),
    [],
  );
  /** Accessibility attributes that link a control with its message. */
  const field = (name: string) => ({
    name,
    "aria-invalid": errors[name] ? (true as const) : undefined,
    "aria-describedby": errors[name] ? "error-" + name : undefined,
  });
  return { errors, report, clear, field, focus, form: form as RefObject<T | null> };
}

export function FieldMessage({ name, errors }: { name: string; errors: FieldErrors }) {
  const message = errors[name];
  if (!message) return null;
  return (
    <small className="field-message" id={"error-" + name}>
      <AlertCircle size={14} aria-hidden="true" /> {message}
    </small>
  );
}

/** Summary above the form when more than one field needs attention; each entry focuses its field. */
export function ErrorSummary({
  errors,
  labels,
  onSelect,
}: {
  errors: FieldErrors;
  labels: Record<string, string>;
  onSelect: (name: string) => void;
}) {
  const names = Object.keys(errors);
  if (names.length < 2) return null;
  return (
    <div className="error-summary" role="alert">
      <strong>Revisa {names.length} campos antes de continuar:</strong>
      <ul>
        {names.map((name) => (
          <li key={name}>
            <button type="button" className="link-button" onClick={() => onSelect(name)}>
              {labels[name] ?? name}
            </button>
            : {errors[name]}
          </li>
        ))}
      </ul>
    </div>
  );
}
