import { useCallback, useId, useRef, useState } from "react";
import type { ComponentProps, FormEvent, ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import {
  Field,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { useDebouncedSearch } from "../../components/common/use-debounced-search";
import type { DeliveryStatus, Page, Role } from "./workspaces-api";

export const roles = ["owner", "admin", "member"] as const;
export const roleLabel: Record<Role, string> = {
  owner: "Owner",
  admin: "Admin",
  member: "Member",
};
export const validRole = (value: string): value is Role =>
  roles.some((role) => role === value);
export const dateLabel = (value: string) => new Date(value).toLocaleString();

export function SelectField({
  label,
  children,
  ...props
}: ComponentProps<"select"> & { label: string }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <select {...props} id={id}>
        {children}
      </select>
    </div>
  );
}

export function deliveryMessage(status: DeliveryStatus) {
  if (status === "submitted") return "Email submitted for delivery.";
  if (status === "unconfirmed")
    return "Invitation saved. Email delivery could not be confirmed.";
  return "Invitation saved. Email delivery failed.";
}

type Loader<T> = (
  cursor: string | undefined,
  signal: AbortSignal,
) => Promise<Page<T>>;
export function PagedItems<T>({
  load,
  render,
  empty,
}: {
  load: Loader<T>;
  render: (items: T[]) => ReactNode;
  empty: string;
}) {
  const [history, setHistory] = useState<string[]>([]);
  const cursor = history.at(-1);
  const read = useCallback(
    (signal: AbortSignal) => load(cursor, signal),
    [cursor, load],
  );
  const { resource, retry } = useResource(read);
  if (resource.state === "loading")
    return (
      <div className="list-loading" role="status">
        <span>Loading…</span>
        <span className="loading-line" aria-hidden="true" />
        <span className="loading-line" aria-hidden="true" />
      </div>
    );
  if (resource.state === "error")
    return (
      <div className="workspace-actions">
        <Notice error>{resource.error}</Notice>
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setHistory([]);
            retry();
          }}
        >
          Reload first page
        </button>
      </div>
    );
  const { items, next_cursor } = resource.data;
  return (
    <>
      {items.length ? render(items) : <p>{empty}</p>}
      {(history.length > 0 || next_cursor) && (
        <div className="workspace-actions" aria-label="Pagination">
          {history.length > 0 && (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                retry();
                setHistory((current) => current.slice(0, -1));
              }}
            >
              Previous page
            </button>
          )}
          {next_cursor && (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                retry();
                setHistory((current) => [...current, next_cursor]);
              }}
            >
              Next page
            </button>
          )}
        </div>
      )}
    </>
  );
}

export function Search({ label }: { label: string }) {
  const [params, setParams] = useSearchParams();
  const q = params.get("q") ?? "";
  function commit(term: string) {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (term) next.set("q", term);
        else next.delete("q");
        return next;
      },
      { replace: true },
    );
  }
  const search = useDebouncedSearch(q, commit);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    search.cancel();
    commit(
      value(new FormData(event.currentTarget), "q").trim().normalize("NFC"),
    );
  }
  return (
    <form
      role="search"
      className="workspace-actions workspace-search"
      onSubmit={submit}
    >
      <Field
        name="q"
        label={label}
        type="search"
        value={search.draft}
        onChange={(event) => search.update(event.currentTarget.value)}
        maxLength={100}
      />
      <button type="submit" className="secondary">
        Search
      </button>
      {(q || search.draft) && (
        <button
          type="button"
          className="secondary"
          onClick={() => {
            search.update("");
            search.cancel();
            commit("");
          }}
        >
          Clear
        </button>
      )}
    </form>
  );
}

export function Confirm({
  label,
  subject,
  description,
  action,
  disabled,
}: {
  label: string;
  subject?: string;
  description: string;
  action: (signal: AbortSignal) => Promise<void>;
  disabled?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = useId();
  const details = useId();
  const submission = useSubmission();
  return (
    <>
      <button
        className="secondary"
        type="button"
        ref={trigger}
        disabled={disabled}
        aria-label={subject ? `${label}: ${subject}` : undefined}
        onClick={() => dialog.current?.showModal()}
      >
        {label}
      </button>
      <dialog
        ref={dialog}
        className="workspace-dialog tile"
        aria-labelledby={title}
        aria-describedby={details}
        onCancel={(event) => {
          if (submission.pending) event.preventDefault();
        }}
        onClose={() => trigger.current?.focus()}
      >
        <h2 id={title}>
          {label}
          {subject ? `: ${subject}` : ""}
        </h2>
        <p id={details}>{description}</p>
        {submission.error && <Notice error>{submission.error}</Notice>}
        <div className="workspace-actions">
          <button
            type="button"
            className="secondary"
            disabled={submission.pending}
            onClick={() => dialog.current?.close()}
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={submission.pending}
            onClick={() => {
              void submission.run(async (signal) => {
                await action(signal);
                dialog.current?.close();
              });
            }}
          >
            {submission.pending ? "Saving…" : "Confirm"}
          </button>
        </div>
      </dialog>
    </>
  );
}
