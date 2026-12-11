import { useCallback, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { Field, Notice, value } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { useDebouncedSearch } from "../../components/common/use-debounced-search";
import { ApiError } from "../../services/api";
import { PagedItems, SelectField } from "../workspaces/workspace-controls";
import { workspaceApi } from "../workspaces/workspaces-api";
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import { dateValid, ProjectForm, statusLabel } from "./project-forms";
import {
  archiveFilter,
  projectsApi,
  projectsPath,
  projectStatus,
} from "./projects-api";
import "./projects.css";

const filterKeys = [
  "q",
  "status",
  "archive_state",
  "deadline_from",
  "deadline_to",
] as const;
export function ReadError({
  message,
  retry,
}: {
  message: string;
  retry: () => void;
}) {
  return (
    <div className="workspace-flow">
      <Notice error>{message}</Notice>
      <div>
        <button type="button" className="secondary" onClick={retry}>
          Try again
        </button>
      </div>
    </div>
  );
}

function Filters({
  workspace,
  params,
}: {
  workspace: string;
  params: URLSearchParams;
}) {
  const [, setParams] = useSearchParams();
  const [error, setError] = useState("");
  const search = useDebouncedSearch(params.get("q") ?? "", (term) => {
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (term) next.set("q", term);
        else next.delete("q");
        return next;
      },
      { replace: true },
    );
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    search.cancel();
    const data = new FormData(event.currentTarget);
    const next = new URLSearchParams({ workspace });
    for (const key of filterKeys) {
      const input = value(data, key).trim().normalize("NFC");
      if (input && !(key === "archive_state" && input === "active"))
        next.set(key, input);
    }
    const from = next.get("deadline_from");
    const to = next.get("deadline_to");
    if (
      (from && !dateValid(from)) ||
      (to && !dateValid(to)) ||
      (from && to && from > to)
    ) {
      setError("Enter a valid deadline range.");
      return;
    }
    const q = next.get("q") ?? "";
    if ([...q].length > 100 || /[\p{Cc}]/u.test(q)) {
      setError("Enter a search term with at most 100 characters.");
      return;
    }
    setError("");
    setParams(next);
  }
  return (
    <form role="search" className="tile workspace-flow" onSubmit={submit}>
      <div className="project-filter-grid">
        <Field
          type="search"
          name="q"
          label="Search projects"
          value={search.draft}
          onChange={(event) => search.update(event.currentTarget.value)}
        />
        <SelectField
          key={`status:${params.get("status") ?? ""}`}
          name="status"
          label="Work status"
          defaultValue={params.get("status") ?? ""}
        >
          <option value="">Any status</option>
          {projectStatus.options.map((status) => (
            <option key={status} value={status}>
              {statusLabel[status]}
            </option>
          ))}
        </SelectField>
        <SelectField
          key={`archive_state:${params.get("archive_state") ?? "active"}`}
          name="archive_state"
          label="Archive state"
          defaultValue={params.get("archive_state") ?? "active"}
        >
          {archiveFilter.options.map((state) => (
            <option key={state} value={state}>
              {state === "all"
                ? "All projects"
                : state === "archived"
                  ? "Archived"
                  : "Active"}
            </option>
          ))}
        </SelectField>
        <Field
          key={`deadline_from:${params.get("deadline_from") ?? ""}`}
          type="date"
          name="deadline_from"
          label="Deadline from"
          defaultValue={params.get("deadline_from") ?? ""}
        />
        <Field
          key={`deadline_to:${params.get("deadline_to") ?? ""}`}
          type="date"
          name="deadline_to"
          label="Deadline to"
          defaultValue={params.get("deadline_to") ?? ""}
        />
      </div>
      {error && <Notice error>{error}</Notice>}
      <div className="workspace-actions">
        <button type="submit">Apply filters</button>
        <Link
          to={projectsPath(workspace)}
          onClick={() => {
            search.update("");
            search.cancel();
            setError("");
          }}
        >
          Clear filters
        </Link>
      </div>
    </form>
  );
}

function ProjectCollection({ workspace }: { workspace: string }) {
  const [params] = useSearchParams();
  const filters = params.toString();
  const navigate = useNavigate();
  const [creating, setCreating] = useState(false);
  const workspaceRead = useCallback(
    (signal: AbortSignal) => workspaceApi.details(workspace, signal),
    [workspace],
  );
  const { resource, retry } = useResource(workspaceRead);
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) => {
      const active = new URLSearchParams(filters);
      const fields: Record<string, string> = {};
      for (const key of filterKeys) {
        const values = active.getAll(key);
        if (values.length > 1)
          return Promise.reject(
            new ApiError(
              "VALIDATION_ERROR",
              "Clear the invalid filters and try again.",
            ),
          );
        if (values[0]) fields[key] = values[0];
      }
      return projectsApi
        .list(workspace, fields, cursor, signal)
        .catch((error: unknown) => {
          if (
            !signal.aborted &&
            error instanceof ApiError &&
            error.code === "WORKSPACE_RESOURCE_NOT_FOUND"
          )
            retry();
          throw error;
        });
    },
    [filters, workspace, retry],
  );
  if (resource.state === "loading")
    return <p role="status">Loading workspace…</p>;
  if (resource.state === "error" || resource.data.id !== workspace)
    return (
      <>
        <WorkspaceSwitcher destination={projectsPath} />
        <ReadError message="This workspace is unavailable." retry={retry} />
      </>
    );
  const workspaceInfo = resource.data;
  return (
    <div className="workspace-flow">
      <header className="heading-row workspace-heading">
        <div>
          <h1>Projects</h1>
          <Link to={`/workspaces/${workspace}`}>{workspaceInfo.name}</Link>
        </div>
        <WorkspaceSwitcher
          selected={workspace}
          name={workspaceInfo.name}
          destination={projectsPath}
        />
      </header>
      {workspaceInfo.can_create_project &&
        (creating ? (
          <ProjectForm
            onCancel={() => setCreating(false)}
            save={async (fields, signal) => {
              const result = await projectsApi.create(
                workspace,
                {
                  name: fields.name,
                  description: fields.description,
                  deadline: fields.deadline,
                },
                signal,
              );
              if (!signal.aborted && result.workspace_id === workspace)
                void navigate(projectsPath(workspace, result.id), {
                  state: { projectCreated: true },
                });
            }}
          />
        ) : (
          <div>
            <button type="button" onClick={() => setCreating(true)}>
              Create project
            </button>
          </div>
        ))}
      <Filters workspace={workspace} params={params} />
      <section className="tile workspace-flow" aria-label="Project results">
        <PagedItems
          key={filters}
          load={load}
          empty={
            filterKeys.some((key) => params.has(key))
              ? "No projects match these filters."
              : "No visible active projects."
          }
          render={(items) => (
            <>
              <p role="status">
                {items.length} {items.length === 1 ? "project" : "projects"} on
                this page
              </p>
              <table className="project-results-table" aria-label="Projects">
                <thead>
                  <tr>
                    <th scope="col">Project</th>
                    <th scope="col">Status</th>
                    <th scope="col">Deadline</th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <th scope="row">
                        <Link to={projectsPath(workspace, item.id)}>
                          {item.name}
                        </Link>
                      </th>
                      <td>
                        <span
                          className="project-status"
                          data-status={item.status}
                        >
                          {statusLabel[item.status]}
                        </span>
                        {item.archive_state === "archived" && (
                          <small>Archived</small>
                        )}
                      </td>
                      <td>
                        {item.deadline ? (
                          <>
                            <time dateTime={item.deadline}>
                              {item.deadline}
                            </time>
                            {item.archive_state === "active" &&
                              item.status !== "completed" &&
                              item.serverDay &&
                              item.deadline < item.serverDay && (
                                <small className="project-overdue">
                                  Overdue
                                </small>
                              )}
                          </>
                        ) : (
                          <span className="hint">No deadline</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        />
      </section>
    </div>
  );
}

export function ProjectListPage() {
  const [params] = useSearchParams();
  const selected = z.uuid().safeParse(params.get("workspace"));
  if (selected.success) {
    const id = selected.data.toLowerCase();
    return <ProjectCollection key={id} workspace={id} />;
  }
  return (
    <div className="workspace-flow">
      <h1>Projects</h1>
      <WorkspaceSwitcher destination={projectsPath} />
    </div>
  );
}
