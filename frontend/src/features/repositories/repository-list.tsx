import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { Notice } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { errorMessage, isAbort } from "../../services/api";
import { projectsApi, projectsPath } from "../projects/projects-api";
import { PagedItems } from "../workspaces/workspace-controls";
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import { repoApi, repoPath } from "./repositories-api";
import type { Repo, RepoScope } from "./repositories-api";
import "./repositories.css";

const uuid = z.uuid();
const resultMessages: Record<string, string> = {
  connected: "GitHub App connected. Select a repository to link.",
  cancelled: "GitHub connection cancelled or awaiting approval.",
  failed:
    "GitHub could not verify the installation. Check your selected repository access and start again.",
  restart:
    "Start a GitHub authorization attempt from CodeSync to finish connecting.",
};
export const statusLabels: Record<Repo["freshness"]["sync_status"], string> = {
  pending: "Synchronization queued",
  syncing: "Synchronizing",
  synced: "Synchronized",
  failed: "Synchronization failed",
  stale: "Stale metadata",
  access_revoked: "Access revoked",
};

export function SyncLabel({ repo }: { repo: Repo }) {
  const status = repo.freshness.sync_status;
  return (
    <span className="repo-sync" data-state={status}>
      <i aria-hidden="true" />
      {statusLabels[status]}
    </span>
  );
}

function CandidatePicker({
  scope,
  installation,
  onLink,
}: {
  scope: RepoScope;
  installation: string;
  onLink: (id: string) => void;
}) {
  const [selected, setSelected] = useState("");
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      repoApi.candidates(scope, installation, cursor, signal),
    [scope, installation],
  );
  return (
    <PagedItems
      load={load}
      empty="No selected GitHub repositories are available."
      render={(items) => (
        <form
          className="repo-picker-step"
          onSubmit={(event) => {
            event.preventDefault();
            if (items.some((item) => item.github_repo_id === selected))
              onLink(selected);
          }}
        >
          <label>
            Repository
            <select
              value={
                items.some((item) => item.github_repo_id === selected)
                  ? selected
                  : ""
              }
              onChange={(event) => setSelected(event.currentTarget.value)}
            >
              <option value="">Select a repository</option>
              {items.map((item) => (
                <option key={item.github_repo_id} value={item.github_repo_id}>
                  {item.full_name} ({item.visibility})
                </option>
              ))}
            </select>
          </label>
          <button
            type="submit"
            disabled={!items.some((item) => item.github_repo_id === selected)}
          >
            Link repository
          </button>
        </form>
      )}
    />
  );
}

function LinkPicker({
  scope,
  canConnect,
  onClose,
}: {
  scope: RepoScope;
  canConnect: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [install, setInstall] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const operation = useRef<AbortController | null>(null);
  const navigate = useNavigate();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      repoApi.installs(scope, cursor, signal),
    [scope],
  );
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => {
      operation.current?.abort();
      element?.close();
    };
  }, []);
  function closePicker() {
    // Closing first removes modal inertness before the parent restores focus.
    dialog.current?.close();
    onClose();
  }
  async function action(
    value: "install" | "authorize" | "link",
    candidate?: string,
  ) {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setPending(true);
    setError("");
    try {
      if (value === "link" && candidate) {
        const repo = await repoApi.link(
          scope,
          install,
          candidate,
          controller.signal,
        );
        if (!controller.signal.aborted)
          void navigate(
            repoPath(scope.workspace_id, scope.project_id, repo.id),
          );
      } else if (value !== "link") {
        const result = await repoApi.connect(scope, value, controller.signal);
        if (!controller.signal.aborted)
          window.location.assign(result.authorization_url);
      }
    } catch (failure) {
      if (!isAbort(failure) && !controller.signal.aborted)
        setError(errorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setPending(false);
      operation.current = null;
    }
  }
  return (
    <dialog
      ref={dialog}
      className="repo-dialog"
      aria-label="Link a GitHub repository"
      onCancel={(event) => {
        event.preventDefault();
        closePicker();
      }}
    >
      <header className="heading-row">
        <h2>Link a GitHub repository</h2>
        <button className="secondary" type="button" onClick={closePicker}>
          Close
        </button>
      </header>
      <p>
        Choose a repository from a personal GitHub App installation with
        selected access.
      </p>
      {error && <Notice error>{error}</Notice>}
      {pending && <p role="status">Working with GitHub…</p>}
      <fieldset disabled={pending}>
        {canConnect && (
          <div className="repo-actions">
            <button type="button" onClick={() => void action("install")}>
              Install GitHub App
            </button>
            <button
              className="secondary"
              type="button"
              onClick={() => void action("authorize")}
            >
              Authorize existing installation
            </button>
          </div>
        )}
        <PagedItems
          load={load}
          empty="No installations are connected to this workspace."
          render={(items) => (
            <label className="repo-picker-step">
              Installation
              <select
                value={items.some((item) => item.id === install) ? install : ""}
                onChange={(event) => setInstall(event.currentTarget.value)}
              >
                <option value="">Select an installation</option>
                {items.map((item) => (
                  <option
                    value={item.id}
                    key={item.id}
                    disabled={item.access_status !== "allowed"}
                  >
                    {item.account_login} · {item.access_status}
                  </option>
                ))}
              </select>
            </label>
          )}
        />
        {install && (
          <CandidatePicker
            key={install}
            scope={scope}
            installation={install}
            onLink={(id) => void action("link", id)}
          />
        )}
      </fieldset>
    </dialog>
  );
}

function ProjectRepositories({
  workspace,
  project,
}: {
  workspace: string;
  project: string;
}) {
  const scope = useMemo(
    () => ({ workspace_id: workspace, project_id: project }),
    [workspace, project],
  );
  const [picker, setPicker] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  const link = useRef<HTMLButtonElement>(null);
  const loadPage = useCallback(
    (signal: AbortSignal) => repoApi.list(scope, cursor, signal),
    [scope, cursor],
  );
  const { resource: current, retry } = useResource(loadPage);
  if (current.state === "loading")
    return <p role="status">Loading project repositories…</p>;
  if (current.state === "error")
    return (
      <div className="repo-actions">
        <Notice error>{current.error}</Notice>
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setCursor(undefined);
            retry();
          }}
        >
          Reload repositories
        </button>
      </div>
    );
  return (
    <>
      <div className="repo-actions">
        {current.data.can_link && (
          <button ref={link} type="button" onClick={() => setPicker(true)}>
            Link repository
          </button>
        )}
        {!current.data.configured && (
          <p>GitHub App integration is unavailable in this environment.</p>
        )}
      </div>
      {picker && current.data.can_link && (
        <LinkPicker
          scope={scope}
          canConnect={current.data.can_connect}
          onClose={() => {
            setPicker(false);
            link.current?.focus();
          }}
        />
      )}
      {current.data.items.length === 0 && (
        <p>No repositories are linked to this project.</p>
      )}
      <div className="repo-cards">
        {current.data.items.map((item) => (
          <article className="tile repo-card" key={item.id}>
            <Link to={repoPath(workspace, project, item.id)}>
              {item.full_name ?? "Repository details"}
            </Link>
            <SyncLabel repo={item} />
            {item.default_branch && (
              <p className="repo-branch-name">
                Default branch <code>{item.default_branch}</code>
              </p>
            )}
          </article>
        ))}
      </div>
      <div className="repo-actions">
        {cursor && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              setCursor(undefined);
              retry();
            }}
          >
            First page
          </button>
        )}
        {current.data.next_cursor && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              retry();
              setCursor(current.data.next_cursor ?? undefined);
            }}
          >
            Next page
          </button>
        )}
      </div>
    </>
  );
}

function ProjectChoice({
  workspace,
  project,
}: {
  workspace: string;
  project?: string;
}) {
  const navigate = useNavigate();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi.list(workspace, { archive_state: "all" }, cursor, signal),
    [workspace],
  );
  return (
    <PagedItems
      load={load}
      empty="No projects are available in this workspace."
      render={(items) => (
        <label className="repo-picker-step">
          Project
          <select
            value={items.some((item) => item.id === project) ? project : ""}
            onChange={(event) =>
              void navigate(repoPath(workspace, event.currentTarget.value))
            }
          >
            <option value="">Select a project</option>
            {items.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
                {item.archive_state === "archived" ? " (archived)" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
    />
  );
}

export function RepositoryListPage() {
  const [query] = useSearchParams();
  const workspace = uuid.safeParse(query.get("workspace_id")).data;
  const project = uuid.safeParse(query.get("project_id")).data;
  const result = query.get("connection");
  return (
    <div className="repo-page">
      <header className="repo-masthead">
        <div>
          <h1>Repositories</h1>
          <p>Browse GitHub repositories linked to your projects.</p>
        </div>
        <WorkspaceSwitcher
          key={workspace}
          selected={workspace}
          destination={repoPath}
        />
      </header>
      {result && Object.hasOwn(resultMessages, result) && (
        <Notice error={result === "failed"}>{resultMessages[result]}</Notice>
      )}
      {workspace && (
        <ProjectChoice
          key={workspace}
          workspace={workspace}
          project={project}
        />
      )}
      {workspace && project && (
        <ProjectRepositories
          key={workspace + ":" + project}
          workspace={workspace}
          project={project}
        />
      )}
      <Link to={projectsPath(workspace)}>Back to projects</Link>
    </div>
  );
}
