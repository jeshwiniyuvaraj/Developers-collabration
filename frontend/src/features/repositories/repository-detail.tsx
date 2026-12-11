import { useCallback, useEffect, useState } from "react";
import { Link, useParams, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { Notice } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { errorMessage, isAbort } from "../../services/api";
import { PagedItems } from "../workspaces/workspace-controls";
import { repoApi, repoPath } from "./repositories-api";
import type { Branch, Repo } from "./repositories-api";
import { SyncLabel } from "./repository-list";

const unsupported = {
  empty_repository: "This repository is empty.",
  too_large: "This file is too large to preview.",
  binary: "Binary content cannot be previewed.",
  unsupported: "This object cannot be previewed.",
};
const formatTime = (time: string | null) =>
  time ? new Date(time).toLocaleString() : "Unavailable";

function BranchChoice({
  id,
  onChoose,
}: {
  id: string;
  onChoose: (value: Branch) => void;
}) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      repoApi.branches(id, cursor, signal),
    [id],
  );
  return (
    <PagedItems
      load={load}
      empty="No branches are available."
      render={(items) => (
        <label className="repo-picker-step">
          Choose branch
          <select
            value=""
            onChange={(event) => {
              const selected = items.find(
                (item) => item.name === event.currentTarget.value,
              );
              if (selected) onChoose(selected);
            }}
          >
            <option value="">Select a branch</option>
            {items.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name}
                {item.is_default ? " (default)" : ""}
              </option>
            ))}
          </select>
        </label>
      )}
    />
  );
}

type Snapshot = { commit_sha: string; ref_cursor: string };
function FileContents({
  id,
  path,
  snapshot,
  open,
}: {
  id: string;
  path: string;
  snapshot?: Snapshot;
  open: (path: string, snapshot: Snapshot) => void;
}) {
  const [cursor, setCursor] = useState<string | undefined>();
  const [pin, setPin] = useState<Snapshot | undefined>(snapshot);
  const load = useCallback(
    (signal: AbortSignal) =>
      repoApi.files(id, { path, cursor, ...pin }, signal),
    [id, path, cursor, pin],
  );
  const { resource, retry } = useResource(load);
  if (resource.state === "loading")
    return <p role="status">Loading repository files…</p>;
  if (resource.state === "error")
    return (
      <div className="repo-actions">
        <Notice error>{resource.error}</Notice>
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setCursor(undefined);
            retry();
          }}
        >
          Reload files
        </button>
      </div>
    );
  const value = resource.data;
  if (value.kind === "unavailable")
    return <p role="status">{unsupported[value.reason]}</p>;
  if (value.kind === "text")
    return (
      <section aria-label="File preview" className="repo-file">
        <div className="repo-file-header">
          <strong>{value.path}</strong>
          <span>{value.size_bytes.toLocaleString()} bytes</span>
        </div>
        <pre tabIndex={0} aria-label="File contents">
          <code>{value.text}</code>
        </pre>
      </section>
    );
  const current = {
    commit_sha: value.commit_sha,
    ref_cursor: value.ref_cursor,
  };
  const parents = path.split("/").filter(Boolean);
  return (
    <div className="repo-file">
      <nav aria-label="Directory path" className="repo-breadcrumb">
        <button
          className="secondary"
          type="button"
          onClick={() => open("", current)}
        >
          Root
        </button>
        {parents.map((part, index) => (
          <button
            key={parents.slice(0, index + 1).join("/")}
            className="secondary"
            type="button"
            onClick={() => open(parents.slice(0, index + 1).join("/"), current)}
          >
            {part}
          </button>
        ))}
      </nav>
      {value.truncated && (
        <Notice>GitHub returned a partial directory listing.</Notice>
      )}
      {value.items.length ? (
        <ul className="repo-file-list">
          {value.items.map((entry) => (
            <li key={entry.path}>
              {entry.kind === "unsupported" ? (
                <span>
                  {entry.name} <small>Preview unavailable</small>
                </span>
              ) : (
                <button
                  type="button"
                  className="repo-file-entry"
                  onClick={() => open(entry.path, current)}
                >
                  <i aria-hidden="true" data-kind={entry.kind} />
                  {entry.name}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>This directory is empty.</p>
      )}
      {(cursor || value.next_cursor) && (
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
          {value.next_cursor && (
            <button
              className="secondary"
              type="button"
              onClick={() => {
                setPin(current);
                setCursor(value.next_cursor ?? undefined);
                retry();
              }}
            >
              Next page
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function RepositoryFiles({ repo }: { repo: Repo }) {
  const [selecting, setSelecting] = useState(false);
  const [branch, setBranch] = useState<Branch | undefined>();
  const [path, setPath] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot | undefined>();
  const [version, setVersion] = useState(0);
  function choose(value?: Branch) {
    setBranch(value);
    setPath("");
    setSnapshot(
      value
        ? { commit_sha: value.head_sha, ref_cursor: value.ref_cursor }
        : undefined,
    );
    setVersion((current) => current + 1);
    setSelecting(false);
  }
  return (
    <>
      <div className="repo-actions repo-file-controls">
        <button
          className="secondary"
          type="button"
          aria-expanded={selecting}
          onClick={() => setSelecting(!selecting)}
        >
          Branch {branch?.name ?? repo.default_branch ?? "unavailable"}
        </button>
        {branch && (
          <button className="secondary" type="button" onClick={() => choose()}>
            Default branch
          </button>
        )}
        {path && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              setPath(path.split("/").slice(0, -1).join("/"));
            }}
          >
            Parent directory
          </button>
        )}
      </div>
      {selecting ? (
        <BranchChoice id={repo.id} onChoose={choose} />
      ) : (
        <FileContents
          key={version + ":" + path}
          id={repo.id}
          path={path}
          snapshot={snapshot}
          open={(next, pin) => {
            setSnapshot(pin);
            setPath(next);
          }}
        />
      )}
    </>
  );
}

function CommitHistory({ id }: { id: string }) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      repoApi.commits(id, cursor, signal),
    [id],
  );
  return (
    <PagedItems
      load={load}
      empty="No commit facts are available in the synchronized scope."
      render={(items) => (
        <ul className="repo-facts">
          {items.map((item) => (
            <li key={item.sha}>
              <strong>{item.message}</strong>
              <span>
                <code>{item.sha.slice(0, 12)}</code> ·{" "}
                {formatTime(item.committed_at)}
              </span>
            </li>
          ))}
        </ul>
      )}
    />
  );
}

function PullRequests({ id }: { id: string }) {
  const [state, setState] = useState("");
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      repoApi.pulls(id, state || undefined, cursor, signal),
    [id, state],
  );
  return (
    <>
      <label className="repo-picker-step">
        Pull request state
        <select
          value={state}
          onChange={(event) => setState(event.currentTarget.value)}
        >
          <option value="">All states</option>
          <option value="open">Open</option>
          <option value="closed">Closed</option>
          <option value="merged">Merged</option>
        </select>
      </label>
      <PagedItems
        key={state}
        load={load}
        empty="No pull requests are available for this filter."
        render={(items) => (
          <ul className="repo-facts">
            {items.map((item) => (
              <li key={item.id}>
                <Link to={"/reviews/" + item.id}>{item.title}</Link>
                <span>
                  #{item.number} · {item.state} ·{" "}
                  {formatTime(item.provider_created_at)}
                </span>
              </li>
            ))}
          </ul>
        )}
      />
    </>
  );
}

const tabs = ["Files", "Commits", "Pull requests"] as const;
function RepositoryDetail({
  id,
  workspace,
  project,
}: {
  id: string;
  workspace?: string;
  project?: string;
}) {
  const [tab, setTab] = useState<(typeof tabs)[number]>("Files");
  const load = useCallback(
    async (signal: AbortSignal) => {
      const value = await repoApi.detail(id, signal);
      if (
        (workspace && value.workspace_id !== workspace) ||
        (project && value.project_id !== project)
      )
        throw new Error("Repository scope changed");
      return value;
    },
    [id, workspace, project],
  );
  const { resource, retry } = useResource(load);
  const [observed, setObserved] = useState<Repo>();
  const [checkError, setCheckError] = useState<string>();
  const repo =
    resource.state === "ready" && !checkError
      ? (observed ?? resource.data)
      : undefined;
  const inProgress =
    repo?.freshness.sync_status === "pending" ||
    repo?.freshness.sync_status === "syncing";
  useEffect(() => {
    if (
      repo?.freshness.access_status !== "allowed" ||
      repo.archive_state === "archived"
    )
      return;
    const controller = new AbortController();
    const due = repo.freshness.retry_at
      ? Date.parse(repo.freshness.retry_at) - Date.now()
      : 0;
    const timer = window.setTimeout(
      () => {
        void load(controller.signal)
          .then((data) => {
            if (!controller.signal.aborted) setObserved(data);
          })
          .catch((error: unknown) => {
            if (!controller.signal.aborted && !isAbort(error))
              setCheckError(errorMessage(error));
          });
      },
      Math.min(2_147_483_647, Math.max(inProgress ? 15_000 : 60_000, due)),
    );
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [inProgress, load, repo]);
  function refresh() {
    setObserved(undefined);
    setCheckError(undefined);
    retry();
  }
  const back = (
    <Link
      to={repoPath(
        repo?.workspace_id ?? workspace,
        repo?.project_id ?? project,
      )}
    >
      Back to repositories
    </Link>
  );
  if (resource.state === "loading")
    return (
      <div className="repo-page">
        {back}
        <p role="status">Loading repository…</p>
      </div>
    );
  if (!repo)
    return (
      <div className="repo-page">
        {back}
        <Notice error>
          {checkError ??
            (resource.state === "error"
              ? resource.error
              : "GitHub access is unavailable.")}
        </Notice>
        <button className="secondary" type="button" onClick={refresh}>
          Reload repository
        </button>
      </div>
    );
  const current = repo;
  const readable = current.freshness.access_status === "allowed";
  const archived = current.archive_state === "archived";
  return (
    <div className="repo-page">
      {back}
      <header className="repo-masthead">
        <div>
          <h1>{current.full_name ?? "Repository"}</h1>
          {current.visibility && <p>{current.visibility} GitHub repository</p>}
        </div>
        <button className="secondary" type="button" onClick={refresh}>
          Refresh status
        </button>
      </header>
      {!readable && (
        <Notice error>
          GitHub access is unavailable. Private repository data is hidden until
          access has been verified.
        </Notice>
      )}
      {archived && (
        <Notice>
          This project is archived. Live file browsing and synchronization are
          paused.
        </Notice>
      )}
      <div className="repo-detail-grid">
        <section className="repo-main" aria-label="Repository browser">
          {readable && (
            <>
              <nav className="repo-tabs" aria-label="Repository views">
                {tabs.map((name) => (
                  <button
                    className="secondary"
                    type="button"
                    key={name}
                    aria-pressed={tab === name}
                    onClick={() => setTab(name)}
                  >
                    {name}
                  </button>
                ))}
              </nav>
              {tab === "Files" &&
                (archived ? (
                  <p>Live files are unavailable for this archived project.</p>
                ) : (
                  <RepositoryFiles repo={current} />
                ))}
              {tab === "Commits" && <CommitHistory id={id} />}
              {tab === "Pull requests" && <PullRequests id={id} />}
            </>
          )}
        </section>
        <aside
          className="tile repo-about"
          aria-label="Repository synchronization"
        >
          <h2>Synchronization</h2>
          <div role="status">
            <SyncLabel repo={current} />
          </div>
          <dl>
            <dt>Coverage</dt>
            <dd>{current.freshness.coverage}</dd>
            <dt>Last successful sync</dt>
            <dd>{formatTime(current.freshness.last_successful_sync_at)}</dd>
            <dt>Last attempt</dt>
            <dd>{formatTime(current.freshness.last_attempted_at)}</dd>
            {current.freshness.retry_at &&
              current.freshness.sync_status !== "synced" && (
                <>
                  <dt>Next eligible attempt</dt>
                  <dd>{formatTime(current.freshness.retry_at)}</dd>
                </>
              )}
          </dl>
        </aside>
      </div>
    </div>
  );
}

export function RepositoryDetailPage() {
  const { id } = useParams();
  const [query] = useSearchParams();
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success)
    return <Notice error>This repository is unavailable.</Notice>;
  const workspace = query.get("workspace_id") ?? undefined;
  const project = query.get("project_id") ?? undefined;
  return (
    <RepositoryDetail
      key={[parsed.data, workspace, project].join(":")}
      id={parsed.data}
      workspace={workspace}
      project={project}
    />
  );
}
