import { useCallback, useState } from "react";
import type { FormEvent } from "react";
import { Notice, useSubmission, value } from "../../components/common/form";
import { ApiError } from "../../services/api";
import {
  Confirm,
  PagedItems,
  SelectField,
} from "../workspaces/workspace-controls";
import { workspaceApi } from "../workspaces/workspaces-api";
import { MilestoneForm, statusLabel } from "./project-forms";
import { projectRole, projectsApi } from "./projects-api";
import type {
  Milestone,
  ProjectDetail,
  ProjectMember,
  ProjectRole,
} from "./projects-api";

const roleLabel: Record<ProjectRole, string> = {
  lead: "Project Lead",
  member: "Project Member",
};

export function Progress({
  project,
  retry,
}: {
  project: ProjectDetail;
  retry: () => void;
}) {
  const { progress } = project;
  return (
    <section className="tile workspace-flow" aria-label="Project progress">
      <h2>Project progress</h2>
      {project.archive_state === "archived" &&
        progress.state === "available" && (
          <p className="hint">Current snapshot of retained tasks</p>
        )}
      {progress.state === "unavailable" ? (
        <div className="workspace-actions">
          <p>Progress unavailable.</p>
          <button className="secondary" type="button" onClick={retry}>
            Retry progress
          </button>
        </div>
      ) : progress.percentage === null ? (
        <p>
          <strong>N/A</strong> · No eligible tasks.
        </p>
      ) : (
        <>
          <p>
            <strong>{progress.percentage}%</strong> ·{" "}
            {progress.completed_task_count} of{" "}
            {progress.total_eligible_task_count} eligible tasks done
          </p>
          <progress
            aria-label="Project tasks complete"
            max={100}
            value={progress.percentage}
          />
        </>
      )}
    </section>
  );
}

function RoleUpdate({
  member,
  update,
}: {
  member: ProjectMember;
  update: (role: ProjectRole, signal: AbortSignal) => Promise<void>;
}) {
  const [role, setRole] = useState(member.role);
  const label = `Change role for ${member.display_name}`;
  return (
    <div className="workspace-actions member-actions">
      <SelectField
        label={label}
        value={role}
        onChange={(event) => {
          const result = projectRole.safeParse(event.target.value);
          if (result.success) setRole(result.data);
        }}
      >
        <option value="member">Project Member</option>
        <option value="lead">Project Lead</option>
      </SelectField>
      <Confirm
        label="Change role"
        subject={member.display_name}
        description={`Change this assignment to ${roleLabel[role]}?`}
        action={(signal) => update(role, signal)}
        disabled={role === member.role}
      />
    </div>
  );
}

function Assignment({
  project,
  viewer,
  save,
}: {
  project: ProjectDetail;
  viewer: string;
  save: (
    member: string,
    role: ProjectRole,
    signal: AbortSignal,
  ) => Promise<void>;
}) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.members(project.workspace_id, undefined, cursor, signal),
    [project.workspace_id],
  );
  const [selected, setSelected] = useState<{ id: string; name: string }>();
  const submission = useSubmission();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected) return;
    const role = projectRole.safeParse(
      value(new FormData(event.currentTarget), "role") || "member",
    );
    if (role.success)
      void submission.run((signal) => save(selected.id, role.data, signal));
  }
  return (
    <section className="tile workspace-flow">
      <h2>Assign workspace member</h2>
      <PagedItems
        load={load}
        empty="No workspace members are available."
        render={(items) => (
          <SelectField
            label="Workspace member"
            value={
              items.some((item) => item.user_id === selected?.id)
                ? selected?.id
                : ""
            }
            onChange={(event) => {
              const current = items.find(
                (item) => item.user_id === event.target.value,
              );
              setSelected(
                current
                  ? { id: current.user_id, name: current.display_name }
                  : undefined,
              );
            }}
          >
            <option value="">Choose a workspace member</option>
            {items.map((item) => (
              <option key={item.user_id} value={item.user_id}>
                {item.display_name} ({item.role})
              </option>
            ))}
          </SelectField>
        )}
      />
      {selected && (
        <form onSubmit={submit} className="workspace-flow">
          <p>
            Selected member: <strong>{selected.name}</strong>
          </p>
          {project.actions.manage_leads && selected.id !== viewer && (
            <SelectField name="role" label="Assignment role">
              <option value="member">Project Member</option>
              <option value="lead">Project Lead</option>
            </SelectField>
          )}
          {submission.error && <Notice error>{submission.error}</Notice>}
          <button type="submit" disabled={submission.pending}>
            {submission.pending ? "Assigning…" : "Assign member"}
          </button>
        </form>
      )}
    </section>
  );
}

type Mutation = (
  operation: () => Promise<unknown>,
  message: string,
  signal: AbortSignal,
) => Promise<void>;

function reconcile(
  error: unknown,
  signal: AbortSignal,
  lost: () => void,
): never {
  if (
    !signal.aborted &&
    error instanceof ApiError &&
    error.code === "PROJECT_RESOURCE_NOT_FOUND"
  )
    lost();
  throw error;
}

export function ProjectMembers({
  project,
  viewer,
  revision,
  mutate,
  lost,
}: {
  project: ProjectDetail;
  viewer: string;
  revision: number;
  mutate: Mutation;
  lost: () => void;
}) {
  const id = project.id;
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi
        .members(id, cursor, signal)
        .catch((error: unknown) => reconcile(error, signal, lost)),
    [id, lost],
  );
  return (
    <div className="workspace-flow">
      <section className="tile workspace-flow" aria-label="Project members">
        <h2>Project members</h2>
        <PagedItems
          key={revision}
          load={load}
          empty="No current project assignments."
          render={(items) => (
            <ul className="workspace-rows">
              {items.map((member) => (
                <li
                  key={member.user_id}
                  className="workspace-member-row workspace-flow"
                >
                  <div className="workspace-row">
                    <strong>{member.display_name}</strong>
                    <span>{roleLabel[member.role]}</span>
                  </div>
                  {member.user_id !== viewer &&
                    project.actions.manage_members && (
                      <div className="workspace-actions">
                        {project.actions.manage_leads && (
                          <RoleUpdate
                            member={member}
                            update={(role, signal) =>
                              mutate(
                                () =>
                                  projectsApi.changeRole(
                                    id,
                                    member.user_id,
                                    role,
                                    signal,
                                  ),
                                "Project role updated.",
                                signal,
                              )
                            }
                          />
                        )}
                        {(member.role === "member" ||
                          project.actions.manage_leads) && (
                          <Confirm
                            label="Remove member"
                            subject={member.display_name}
                            description="Remove the project assignment? Historical activity will be retained."
                            action={(signal) =>
                              mutate(
                                () =>
                                  projectsApi.remove(
                                    id,
                                    member.user_id,
                                    signal,
                                  ),
                                "Project member removed.",
                                signal,
                              )
                            }
                          />
                        )}
                      </div>
                    )}
                </li>
              ))}
            </ul>
          )}
        />
      </section>
      {project.actions.manage_members && (
        <Assignment
          key={revision}
          project={project}
          viewer={viewer}
          save={(member, role, signal) =>
            mutate(
              () => projectsApi.assign(id, member, role, signal),
              "Project member assigned.",
              signal,
            )
          }
        />
      )}
    </div>
  );
}

function MilestoneRow({
  milestone,
  project,
  mutate,
}: {
  milestone: Milestone;
  project: ProjectDetail;
  mutate: Mutation;
}) {
  const [editing, setEditing] = useState(false);
  const overdue =
    project.archive_state === "active" &&
    milestone.status !== "completed" &&
    project.serverDay &&
    milestone.due_date < project.serverDay;
  return (
    <li className="workspace-member-row workspace-flow">
      <details>
        <summary>
          {milestone.title} · {milestone.due_date} ·{" "}
          {statusLabel[milestone.status]}
          {overdue ? " · Overdue" : ""}
        </summary>
        <p>
          Due <time dateTime={milestone.due_date}>{milestone.due_date}</time>
        </p>
        {project.deadline && milestone.due_date > project.deadline && (
          <p className="hint">Due after the project deadline.</p>
        )}
      </details>
      {project.actions.manage_milestones &&
        (editing ? (
          <MilestoneForm
            initial={milestone}
            deadline={project.deadline}
            onCancel={() => setEditing(false)}
            save={(fields, signal) =>
              mutate(
                () => projectsApi.updateMilestone(milestone.id, fields, signal),
                "Milestone updated.",
                signal,
              )
            }
          />
        ) : (
          <button
            type="button"
            className="secondary"
            aria-label={`Edit milestone: ${milestone.title}`}
            onClick={() => setEditing(true)}
          >
            Edit milestone
          </button>
        ))}
    </li>
  );
}

export function ProjectMilestones({
  project,
  revision,
  mutate,
  lost,
}: {
  project: ProjectDetail;
  revision: number;
  mutate: Mutation;
  lost: () => void;
}) {
  const id = project.id;
  const [creating, setCreating] = useState(false);
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi
        .milestones(id, cursor, signal)
        .catch((error: unknown) => reconcile(error, signal, lost)),
    [id, lost],
  );
  return (
    <section className="tile workspace-flow" aria-label="Milestones">
      <h2>Milestones</h2>
      {project.actions.manage_milestones &&
        (creating ? (
          <MilestoneForm
            deadline={project.deadline}
            onCancel={() => setCreating(false)}
            save={async (fields, signal) => {
              await mutate(
                () => projectsApi.createMilestone(id, fields, signal),
                "Milestone created.",
                signal,
              );
              if (!signal.aborted) setCreating(false);
            }}
          />
        ) : (
          <button type="button" onClick={() => setCreating(true)}>
            Create milestone
          </button>
        ))}
      <PagedItems
        key={revision}
        load={load}
        empty="No milestones yet."
        render={(items) => (
          <ul className="workspace-rows">
            {items.map((milestone) => (
              <MilestoneRow
                key={milestone.id}
                milestone={milestone}
                project={project}
                mutate={mutate}
              />
            ))}
          </ul>
        )}
      />
    </section>
  );
}
