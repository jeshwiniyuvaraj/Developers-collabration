import { useCallback, useState } from "react";
import type { FormEvent } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import {
  Field,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import {
  Confirm,
  PagedItems,
  roleLabel,
  Search,
  SelectField,
} from "./workspace-controls";
import { useWorkspace } from "./workspace-pages";
import { workspaceApi, workspacePath } from "./workspaces-api";
import type { Team } from "./workspaces-api";

function TeamForm({
  team,
  onSave,
}: {
  team?: Team;
  onSave: (
    body: { name: string; description: string | null },
    signal: AbortSignal,
  ) => Promise<void>;
}) {
  const submission = useSubmission();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void submission.run((signal) =>
      onSave(
        {
          name: value(data, "name").trim(),
          description: value(data, "description").trim() || null,
        },
        signal,
      ),
    );
  }
  return (
    <form className="form-stack" onSubmit={submit}>
      {submission.error && <Notice error>{submission.error}</Notice>}
      <Field
        label="Team name"
        name="name"
        defaultValue={team?.name}
        required
        minLength={2}
        maxLength={80}
      />
      <label className="field">
        Description{" "}
        <textarea
          name="description"
          rows={4}
          maxLength={500}
          defaultValue={team?.description ?? ""}
        />
      </label>
      <button type="submit" disabled={submission.pending}>
        {submission.pending ? "Saving…" : team ? "Save team" : "Create team"}
      </button>
    </form>
  );
}

export function TeamList() {
  const { workspace } = useWorkspace();
  const [params] = useSearchParams();
  const q = params.get("q") ?? "";
  const id = workspace.id;
  const navigate = useNavigate();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.teams(id, q, cursor, signal),
    [id, q],
  );
  return (
    <div className="workspace-flow">
      <section className="tile">
        <h2>Teams</h2>
        <Search label="Search teams" />
        <PagedItems
          key={q}
          load={load}
          empty={q ? "No teams match your search." : "There are no teams yet."}
          render={(items) => (
            <ul className="entity-cards">
              {items.map((item) => (
                <li className="tile entity-card" key={item.id}>
                  <h3>
                    <Link to={`${workspacePath(id)}/teams/${item.id}`}>
                      {item.name}
                    </Link>
                  </h3>
                  <p className="team-description">
                    {item.description ?? "No description."}
                  </p>
                </li>
              ))}
            </ul>
          )}
        />
      </section>
      {workspace.role !== "member" && (
        <section className="tile workspace-form-panel">
          <h2>Create a team</h2>
          <TeamForm
            onSave={async (body, signal) => {
              const team = await workspaceApi.createTeam(id, body, signal);
              await navigate(`${workspacePath(id)}/teams/${team.id}`);
            }}
          />
        </section>
      )}
    </div>
  );
}

function AssignMember({
  id,
  team,
  changed,
}: {
  id: string;
  team: string;
  changed: () => void;
}) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.members(id, undefined, cursor, signal),
    [id],
  );
  const submission = useSubmission();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void submission.run(async (signal) => {
      await workspaceApi.addTeamMember(id, team, value(data, "member"), signal);
      changed();
    });
  }
  return (
    <>
      {submission.error && <Notice error>{submission.error}</Notice>}
      <PagedItems
        load={load}
        empty="No workspace members are available."
        render={(members) => (
          <form className="form-stack" onSubmit={submit}>
            <SelectField
              label="Workspace member"
              name="member"
              required
              defaultValue=""
            >
              <option value="">Select a member</option>
              {members.map((member) => (
                <option key={member.user_id} value={member.user_id}>
                  {member.display_name} ({roleLabel[member.role]})
                </option>
              ))}
            </SelectField>
            <button type="submit" disabled={submission.pending}>
              {submission.pending ? "Saving…" : "Add to team"}
            </button>
          </form>
        )}
      />
    </>
  );
}

function TeamScope({ teamId }: { teamId: string }) {
  const { workspace } = useWorkspace();
  const id = workspace.id;
  const manager = workspace.role !== "member";
  const navigate = useNavigate();
  const [revision, setRevision] = useState(0);
  const [message, setMessage] = useState("");
  const load = useCallback(
    (signal: AbortSignal) => workspaceApi.team(id, teamId, signal),
    [id, teamId],
  );
  const roster = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.teamMembers(id, teamId, cursor, signal),
    [id, teamId],
  );
  const { resource, retry } = useResource(load);
  function changed(message: string) {
    setMessage(message);
    setRevision((previous) => previous + 1);
  }
  if (resource.state === "loading") return <p role="status">Loading team…</p>;
  if (resource.state === "error")
    return (
      <div className="workspace-actions">
        <Notice error>{resource.error}</Notice>
        <button type="button" className="secondary" onClick={retry}>
          Try again
        </button>
        <Link to={`${workspacePath(id)}/teams`}>Back to teams</Link>
      </div>
    );
  const team = resource.data;
  return (
    <div className="workspace-flow">
      <Link to={`${workspacePath(id)}/teams`}>Back to teams</Link>
      <h2>{team.name}</h2>
      {team.description && (
        <p className="team-description">{team.description}</p>
      )}
      {message && <Notice>{message}</Notice>}
      <div className={manager ? "workspace-grid" : "workspace-flow"}>
        <section className="tile">
          <h3>Team members</h3>
          <PagedItems
            key={revision}
            load={roster}
            empty="This team has no members."
            render={(items) => (
              <ul className="workspace-rows">
                {items.map((item) => (
                  <li className="workspace-row" key={item.user_id}>
                    <div>
                      <strong>{item.display_name}</strong>
                      <small>{roleLabel[item.role]}</small>
                    </div>
                    {manager && (
                      <Confirm
                        label="Remove from team"
                        subject={item.display_name}
                        description="This removes the team assignment."
                        action={async (signal) => {
                          await workspaceApi.removeTeamMember(
                            id,
                            teamId,
                            item.user_id,
                            signal,
                          );
                          changed("Team member removed.");
                        }}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )}
          />
        </section>
        {manager && (
          <div className="workspace-flow">
            <section className="tile">
              <h3>Add a team member</h3>
              <AssignMember
                id={id}
                team={teamId}
                changed={() => changed("Team member added.")}
              />
            </section>
            <section className="tile">
              <h3>Edit team</h3>
              <TeamForm
                team={team}
                onSave={async (body, signal) => {
                  await workspaceApi.updateTeam(id, teamId, body, signal);
                  setMessage("Team settings saved.");
                  retry();
                }}
              />
            </section>
            <section className="tile">
              <h3>Delete this team</h3>
              <Confirm
                label="Delete team"
                description="This removes the team and its team assignments."
                action={async (signal) => {
                  await workspaceApi.deleteTeam(id, teamId, signal);
                  await navigate(`${workspacePath(id)}/teams`, {
                    replace: true,
                  });
                }}
              />
            </section>
          </div>
        )}
      </div>
    </div>
  );
}

export function TeamOverview() {
  const { teamId } = useParams();
  return teamId ? <TeamScope key={teamId} teamId={teamId} /> : null;
}
