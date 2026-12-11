import { useCallback, useEffect, useState } from "react";
import {
  Link,
  NavLink,
  useLocation,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { z } from "zod";
import { useSession } from "../../app/session";
import { Notice } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { ApiError } from "../../services/api";
import { Confirm } from "../workspaces/workspace-controls";
import { ProjectForm, statusLabel } from "./project-forms";
import { ReadError } from "./project-list-page";
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import {
  Progress,
  ProjectMembers,
  ProjectMilestones,
} from "./project-sections";
import { projectsApi, projectsPath } from "./projects-api";
import { taskPath } from "../tasks/tasks-api";
import { repoPath } from "../repositories/repositories-api";
import type { ProjectDetail, ProjectFields } from "./projects-api";

const unavailable = "This project resource is unavailable.";
const uuid = z.uuid();
type Mutation = (
  operation: () => Promise<unknown>,
  message: string,
  signal: AbortSignal,
) => Promise<void>;

function projectPatch(
  current: ProjectDetail,
  fields: ProjectFields,
): Partial<ProjectFields> {
  const patch: Partial<ProjectFields> = {};
  if (current.name !== fields.name) patch.name = fields.name;
  if (current.description !== fields.description)
    patch.description = fields.description;
  if (current.deadline !== fields.deadline) patch.deadline = fields.deadline;
  if (current.status !== fields.status) patch.status = fields.status;
  return patch;
}

function MilestonePreview({
  project,
  onAccessLost,
}: {
  project: ProjectDetail;
  onAccessLost: () => void;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        return await projectsApi.milestones(project.id, undefined, signal, 3);
      } catch (error) {
        if (
          !signal.aborted &&
          error instanceof ApiError &&
          error.code === "PROJECT_RESOURCE_NOT_FOUND"
        )
          onAccessLost();
        throw error;
      }
    },
    [project.id, onAccessLost],
  );
  const { resource, retry } = useResource(load);
  return (
    <section
      className="tile workspace-flow"
      aria-labelledby="overview-milestones"
    >
      <h2 id="overview-milestones">Milestone overview</h2>
      {resource.state === "loading" && (
        <p role="status">Loading milestone overview…</p>
      )}
      {resource.state === "error" && (
        <ReadError message={resource.error} retry={retry} />
      )}
      {resource.state === "ready" &&
        (resource.data.items.length ? (
          <ul className="workspace-rows milestone-preview">
            {resource.data.items.map((item) => (
              <li key={item.id} className="workspace-row">
                <strong>{item.title}</strong>
                <small>
                  <time dateTime={item.due_date}>{item.due_date}</time> ·{" "}
                  {statusLabel[item.status]}
                </small>
              </li>
            ))}
          </ul>
        ) : (
          <p>No milestones yet.</p>
        ))}
      <Link to={projectsPath(project.workspace_id, project.id, "milestones")}>
        View milestones
      </Link>
    </section>
  );
}

function Overview({
  project,
  retry,
  mutate,
}: {
  project: ProjectDetail;
  retry: () => void;
  mutate: Mutation;
}) {
  const [editing, setEditing] = useState(false);
  return (
    <div className="workspace-grid">
      <section className="tile workspace-flow" aria-label="Project information">
        <h2>Project information</h2>
        <p className="team-description">
          {project.description ?? "No description."}
        </p>
        <dl className="project-metadata">
          <dt>Status</dt>
          <dd>{statusLabel[project.status]}</dd>
          <dt>Deadline</dt>
          <dd>
            {project.deadline ? (
              <>
                <time dateTime={project.deadline}>{project.deadline}</time>
                {project.archive_state === "active" &&
                  project.status !== "completed" &&
                  project.serverDay &&
                  project.deadline < project.serverDay &&
                  " · Overdue"}
              </>
            ) : (
              "No deadline"
            )}
          </dd>
          {project.archived_at && (
            <>
              <dt>Archived</dt>
              <dd>
                <time dateTime={project.archived_at}>
                  {new Date(project.archived_at).toLocaleString()}
                </time>
              </dd>
            </>
          )}
        </dl>
        {project.actions.edit &&
          (editing ? (
            <ProjectForm
              initial={project}
              onCancel={() => setEditing(false)}
              save={async (fields, signal) => {
                const patch = projectPatch(project, fields);
                if (!Object.keys(patch).length) {
                  setEditing(false);
                  return;
                }
                await mutate(
                  () => projectsApi.update(project.id, patch, signal),
                  "Project updated.",
                  signal,
                );
              }}
            />
          ) : (
            <div>
              <button type="button" onClick={() => setEditing(true)}>
                Edit project
              </button>
            </div>
          ))}
      </section>
      <div className="workspace-flow">
        <Progress project={project} retry={retry} />
        <MilestonePreview project={project} onAccessLost={retry} />
      </div>
    </div>
  );
}

function ProjectView({
  id,
  workspace,
  section,
}: {
  id: string;
  workspace?: string;
  section?: string;
}) {
  const location = useLocation();
  const { status } = useSession();
  const [notice, setNotice] = useState<
    { text: string; error?: boolean } | undefined
  >(
    location.state?.projectCreated === true
      ? { text: "Project created." }
      : undefined,
  );
  const [revision, setRevision] = useState(0);
  const load = useCallback(
    async (signal: AbortSignal) => {
      const result = await projectsApi.detail(id, signal);
      if (result.id !== id || (workspace && result.workspace_id !== workspace))
        throw new ApiError("PROJECT_RESOURCE_NOT_FOUND", unavailable);
      return result;
    },
    [id, workspace],
  );
  const { resource, retry } = useResource(load);
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") retry();
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [retry]);
  function refresh(message: string, error = false) {
    setNotice({ text: message, error });
    setRevision((current) => current + 1);
    retry();
  }
  async function mutate(
    operation: () => Promise<unknown>,
    message: string,
    signal: AbortSignal,
  ) {
    try {
      await operation();
      if (!signal.aborted) refresh(message);
    } catch (error) {
      if (
        !signal.aborted &&
        error instanceof ApiError &&
        (error.code === "PROJECT_ARCHIVED" ||
          error.code === "PROJECT_ACTION_DENIED" ||
          error.code === "PROJECT_RESOURCE_NOT_FOUND" ||
          error.code.endsWith("_STATUS_CONFLICT"))
      ) {
        refresh(error.message, true);
      } else throw error;
    }
  }
  if (resource.state === "loading")
    return <p role="status">Loading project and progress…</p>;
  if (resource.state === "error")
    return (
      <div className="workspace-flow">
        <Link to={projectsPath(workspace)}>Back to projects</Link>
        <ReadError message={resource.error} retry={retry} />
      </div>
    );
  if (status.kind !== "user") return null;
  const project = resource.data;
  const selected = project.workspace_id;
  return (
    <div className="workspace-flow">
      <header className="heading-row workspace-heading">
        <div>
          <Link to={projectsPath(selected)}>Back to projects</Link>
          <h1>{project.name}</h1>
          {project.archive_state === "archived" && (
            <p className="hint">Archived · Read-only history</p>
          )}
        </div>
        <WorkspaceSwitcher selected={selected} destination={projectsPath} />
      </header>
      {notice && <Notice error={notice.error}>{notice.text}</Notice>}
      <nav className="workspace-tabs" aria-label="Project navigation">
        <NavLink end to={projectsPath(selected, id)}>
          Overview
        </NavLink>
        <NavLink to={projectsPath(selected, id, "members")}>Members</NavLink>
        <NavLink to={projectsPath(selected, id, "milestones")}>
          Milestones
        </NavLink>
        <Link to={taskPath({ workspace_id: selected, project_id: id })}>
          Tasks and sprints
        </Link>
        <Link to={repoPath(selected, id)}>Repositories</Link>
      </nav>
      {section === "members" ? (
        <ProjectMembers
          project={project}
          viewer={status.user.id}
          revision={revision}
          mutate={mutate}
          lost={retry}
        />
      ) : section === "milestones" ? (
        <ProjectMilestones
          project={project}
          revision={revision}
          mutate={mutate}
          lost={retry}
        />
      ) : (
        <div className="workspace-flow">
          <Overview project={project} retry={retry} mutate={mutate} />
          {project.actions.archive && (
            <div>
              <Confirm
                label="Archive project"
                subject={project.name}
                description="Archive this project? Its details, members, and milestones will be retained as read-only history."
                action={(signal) =>
                  mutate(
                    () => projectsApi.archive(id, signal),
                    "Project archived.",
                    signal,
                  )
                }
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function ProjectDetailPage() {
  const { id, section } = useParams();
  const [params] = useSearchParams();
  const raw = params.get("workspace");
  const workspace = raw ? uuid.safeParse(raw) : undefined;
  const project = uuid.safeParse(id);
  if (
    !project.success ||
    (workspace && !workspace.success) ||
    (section && !["members", "milestones"].includes(section))
  )
    return (
      <div className="workspace-flow">
        <Link to="/projects">Back to projects</Link>
        <Notice error>{unavailable}</Notice>
      </div>
    );
  const selected = workspace?.data?.toLowerCase();
  const projectId = project.data.toLowerCase();
  return (
    <ProjectView
      key={`${selected ?? ""}:${projectId}`}
      id={projectId}
      workspace={selected}
      section={section}
    />
  );
}
