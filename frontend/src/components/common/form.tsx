import { useEffect, useId, useRef, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { errorMessage, isAbort } from "../../services/api";

export type FieldProps = ComponentProps<"input"> & {
  label: string;
  hint?: string;
  error?: string;
  trailingControl?: ReactNode;
};
export function Field({
  label,
  hint,
  error,
  id: suppliedId,
  trailingControl,
  ...input
}: FieldProps) {
  const generatedId = useId();
  const id = suppliedId ?? generatedId;
  const field = (
    <input
      {...input}
      id={id}
      aria-invalid={error ? true : undefined}
      aria-describedby={hint || error ? `${id}-help` : undefined}
    />
  );
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      {trailingControl ? (
        <div className="field-with-control">
          {field}
          {trailingControl}
        </div>
      ) : (
        field
      )}
      {(error || hint) && (
        <span id={`${id}-help`} className={error ? "error-text" : "hint"}>
          {error || hint}
        </span>
      )}
    </div>
  );
}

export function Notice({
  children,
  error = false,
}: {
  children: ReactNode;
  error?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, [children]);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className={error ? "notice notice-error" : "notice"}
      role={error ? "alert" : "status"}
    >
      {children}
    </div>
  );
}

export function useSubmission() {
  const active = useRef<AbortController | null>(null);
  const [state, setState] = useState<{ pending: boolean; error?: string }>({
    pending: false,
  });
  useEffect(() => () => active.current?.abort(), []);
  async function run(work: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setState({ pending: true });
    try {
      await work(controller.signal);
      if (!controller.signal.aborted) setState({ pending: false });
    } catch (error) {
      if (!controller.signal.aborted)
        setState({
          pending: false,
          error: isAbort(error) ? undefined : errorMessage(error),
        });
    } finally {
      active.current = null;
    }
  }
  return { ...state, run };
}

export function value(data: FormData, field: string): string {
  const result = data.get(field);
  return typeof result === "string" ? result : "";
}

export function focusInvalid(
  form: HTMLFormElement,
  errors: Record<string, string>,
) {
  const input = Array.from(form.elements).find(
    (element) =>
      (element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement) &&
      Object.hasOwn(errors, element.name),
  );
  if (input instanceof HTMLElement) requestAnimationFrame(() => input.focus());
}
