import { useCallback, useEffect, useState } from "react";
import type { FormEvent } from "react";
import {
  Link,
  NavLink,
  Outlet,
  useNavigate,
  useOutletContext,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { Field, Notice, useSubmission } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import {
  Confirm,
  dateLabel,
  PagedItems,
  roleLabel,
  Search,
} from "./workspace-controls";
import { workspaceApi, workspacePath } from "./workspaces-api";
import type { Workspace } from "./workspaces-api";
import { WorkspaceSwitcher } from "./workspace-switcher";
import "./workspaces.css";

function WorkspaceForm({
  existing,
  onSave,
}: {
  existing?: Workspace;
  onSave: (
    fields: { name: string; slug: string },
    signal: AbortSignal,
  ) => Promise<Workspace>;
}) {
  const submission = useSubmission();
  const [name, setName] = useState(existing?.name ?? "");
  const [slug, setSlug] = useState(existing?.slug ?? "");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submission.run(async (signal) => {
      const saved = await onSave(
        { name: name.trim(), slug: slug.trim() },
        signal,
      );
      setName(saved.name);
      setSlug(saved.slug);
    });
  }
  return (
    <form className="form-stack" onSubmit={submit}>
      {submission.error && <Notice error>{submission.error}</Notice>}
      <Field
        label="Workspace name"
        name="name"
        value={name}
        onChange={(event) => setName(event.currentTarget.value)}
        disabled={submission.pending}
        required
        minLength={2}
        maxLength={80}
      />
      <Field
        label="Workspace slug"
        name="slug"
        hint="Use 3–63 letters or digits, with single hyphens between words."
        value={slug}
        onChange={(event) => setSlug(event.currentTarget.value)}
        disabled={submission.pending}
        required
        minLength={3}
        maxLength={63}
      />
      <button type="submit" disabled={submission.pending}>
        {submission.pending
          ? "Saving…"
          : existing
            ? "Save settings"
            : "Create workspace"}
      </button>
    </form>
  );
}

export function WorkspaceList() {
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const navigate = useNavigate();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.list(q, cursor, signal),
    [q],
  );
  return (
    <div className="workspace-flow">
      <h1>Workspaces</h1>
      <div className="workspace-grid">
        <section className="tile">
          <h2>Your workspaces</h2>
          <Search label="Search workspaces" />
          <PagedItems
            key={q}
            load={load}
            empty={
              q
                ? "No workspaces match your search."
                : "You do not belong to a workspace yet."
            }
            render={(items) => (
              <ul className="workspace-rows">
                {items.map((item) => (
                  <li className="workspace-row" key={item.id}>
                    <div>
                      <Link to={workspacePath(item.id)}>{item.name}</Link>
                      <small>{item.slug}</small>
                    </div>
                    <span className="chip">{roleLabel[item.role]}</span>
                  </li>
                ))}
              </ul>
            )}
          />
        </section>
        <section className="tile">
          <h2>Create a workspace</h2>
          <WorkspaceForm
            onSave={async (fields, signal) => {
              const created = await workspaceApi.create(fields, signal);
              await navigate(workspacePath(created.id));
              return created;
            }}
          />
        </section>
      </div>
    </div>
  );
}

type WorkspaceContext = { workspace: Workspace; refresh: () => void };
export const useWorkspace = () => useOutletContext<WorkspaceContext>();

function WorkspaceScope({ id }: { id: string }) {
  const [revision, setRevision] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) => workspaceApi.details(id, signal),
    [id, revision],
  );
  const { resource, retry } = useResource(load);
  const refresh = useCallback(
    () => setRevision((previous) => previous + 1),
    [],
  );
  useEffect(() => {
    const visible = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [refresh]);
  if (resource.state === "loading")
    return <p role="status">Loading workspace…</p>;
  if (resource.state === "error")
    return (
      <div className="workspace-flow">
        <Notice error>{resource.error}</Notice>
        <div className="workspace-actions">
          <button type="button" className="secondary" onClick={retry}>
            Try again
          </button>
          <Link to="/workspaces">Back to workspaces</Link>
        </div>
      </div>
    );
  const workspace = resource.data;
  const base = workspacePath(id);
  return (
    <div className="workspace-flow">
      <header className="heading-row workspace-heading">
        <div>
          <h1>{workspace.name}</h1>
          <p className="hint">
            {workspace.slug} · {roleLabel[workspace.role]}
          </p>
        </div>
        <WorkspaceSwitcher
          selected={workspace.id}
          name={workspace.name}
          destination={workspacePath}
        />
      </header>
      <nav className="workspace-tabs" aria-label="Workspace navigation">
        <NavLink end to={base}>
          Overview
        </NavLink>
        <NavLink to={`${base}/members`}>Members</NavLink>
        <NavLink to={`${base}/teams`}>Teams</NavLink>
        <Link to={`/projects?workspace=${id}`}>Projects</Link>
        {workspace.role !== "member" && (
          <NavLink to={`${base}/invitations`}>Invitations</NavLink>
        )}
        <NavLink to={`${base}/settings`}>Settings</NavLink>
      </nav>
      <Outlet context={{ workspace, refresh } satisfies WorkspaceContext} />
    </div>
  );
}

export function WorkspaceLayout() {
  const { id } = useParams();
  return id ? <WorkspaceScope key={id} id={id} /> : null;
}

export function WorkspaceOverview() {
  const { workspace } = useWorkspace();
  const id = workspace.id;
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.activity(id, cursor, signal),
    [id],
  );
  return (
    <section className="tile">
      <h2>Overview</h2>
      {workspace.role === "member" ? (
        <p>
          Browse the{" "}
          <Link to={`${workspacePath(id)}/members`}>member directory</Link> or{" "}
          <Link to={`${workspacePath(id)}/teams`}>teams</Link>.
        </p>
      ) : (
        <>
          <h3>Workspace activity</h3>
          <PagedItems
            load={load}
            empty="There is no recent activity."
            render={(items) => (
              <ul className="workspace-rows">
                {items.map((item) => (
                  <li className="workspace-row" key={item.id}>
                    <span>{item.summary}</span>
                    <time dateTime={item.occurred_at}>
                      {dateLabel(item.occurred_at)}
                    </time>
                  </li>
                ))}
              </ul>
            )}
          />
        </>
      )}
    </section>
  );
}

export function WorkspaceSettings() {
  const { workspace, refresh } = useWorkspace();
  const [saved, setSaved] = useState(false);
  const navigate = useNavigate();
  return (
    <div className="workspace-grid">
      <section className="tile">
        <h2>Workspace settings</h2>
        {saved && <Notice>Workspace settings saved.</Notice>}
        {workspace.role === "owner" ? (
          <WorkspaceForm
            existing={workspace}
            onSave={async (fields, signal) => {
              const updated = await workspaceApi.update(
                workspace.id,
                fields,
                signal,
              );
              setSaved(true);
              refresh();
              return updated;
            }}
          />
        ) : (
          <dl className="details">
            <dt>Name</dt>
            <dd>{workspace.name}</dd>
            <dt>Slug</dt>
            <dd>{workspace.slug}</dd>
          </dl>
        )}
      </section>
      <section className="tile">
        <h2>Leave this workspace</h2>
        <p>Leaving removes your access to this workspace and its teams.</p>
        <Confirm
          label="Leave workspace"
          description="Your account and any other workspaces will remain available."
          action={async (signal) => {
            await workspaceApi.leave(workspace.id, signal);
            await navigate("/workspaces", { replace: true });
          }}
        />
      </section>
    </div>
  );
}
