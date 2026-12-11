import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  Field,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { ReadError } from "../projects/project-list-page";
import { Confirm } from "../workspaces/workspace-controls";
import { sprintLabel, tasksApi } from "./tasks-api";
import type { Scope, Sprint, SprintDraft } from "./tasks-api";

export function SprintProgress({ sprint }: { sprint: Sprint }) {
  const {
    completed_task_count: done,
    total_eligible_task_count: total,
    basis,
  } = sprint.progress;
  return (
    <div className="sprint-progress">
      <span>
        {basis === "at_closure" ? "At closure" : "Current progress"} ·{" "}
        {total === 0 ? "No eligible tasks" : `${done} of ${total} tasks done`}
      </span>
      {total > 0 && (
        <progress aria-label="Sprint progress" value={done} max={total} />
      )}
    </div>
  );
}

function SprintForm({
  sprint,
  save,
  cancel,
}: {
  sprint?: Sprint;
  save: (data: SprintDraft, signal: AbortSignal) => Promise<void>;
  cancel: () => void;
}) {
  const submission = useSubmission();
  const [validation, setValidation] = useState("");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = value(data, "name").trim();
    const start_date = value(data, "start_date");
    const end_date = value(data, "end_date");
    if (
      [...name].length < 2 ||
      [...name].length > 100 ||
      !start_date ||
      !end_date ||
      start_date > end_date
    ) {
      setValidation(
        "Enter a name of 2–100 characters and an end date on or after the start date.",
      );
      return;
    }
    setValidation("");
    void submission.run((signal) =>
      save({ name, start_date, end_date }, signal),
    );
  }
  return (
    <form className="tile workspace-flow task-edit" onSubmit={submit}>
      <fieldset disabled={submission.pending}>
        <legend>{sprint ? "Edit sprint" : "New sprint"}</legend>
        <Field
          name="name"
          label="Sprint name"
          defaultValue={sprint?.name}
          required
          autoFocus
        />
        <Field
          type="date"
          name="start_date"
          label="Start date"
          defaultValue={sprint?.start_date}
          required
        />
        <Field
          type="date"
          name="end_date"
          label="End date"
          defaultValue={sprint?.end_date}
          required
        />
      </fieldset>
      {(validation || submission.error) && (
        <Notice error>{validation || submission.error}</Notice>
      )}
      <div className="workspace-actions">
        <button type="submit" disabled={submission.pending}>
          {sprint ? "Save sprint" : "Create sprint"}
        </button>
        <button
          type="button"
          className="secondary"
          disabled={submission.pending}
          onClick={cancel}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}

export function SprintPanel({
  scope,
  selected,
  destination,
}: {
  scope: Scope;
  selected: string;
  destination: (sprint?: string) => string;
}) {
  const [cursor, setCursor] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(
    (signal: AbortSignal) => tasksApi.sprints(scope, cursor, signal),
    [scope, cursor],
  );
  const { resource, retry } = useResource(load);
  return (
    <section className="tile workspace-flow" aria-label="Sprint planning">
      <div className="heading-row">
        <h2>Sprints</h2>
        <Link to={destination()}>Unscheduled backlog</Link>
      </div>
      {resource.state === "loading" && <p role="status">Loading sprints…</p>}
      {resource.state === "error" && (
        <ReadError
          message={resource.error}
          retry={() => {
            setCursor(undefined);
            retry();
          }}
        />
      )}
      {resource.state === "ready" && (
        <>
          {resource.data.items.length ? (
            <ul className="sprint-list">
              {resource.data.items.map((item) => (
                <li key={item.id}>
                  <Link
                    to={destination(item.id)}
                    aria-current={selected === item.id ? "page" : undefined}
                  >
                    {item.name}
                  </Link>
                  <span>
                    {sprintLabel[item.status]} · {item.start_date} to{" "}
                    {item.end_date}
                  </span>
                  <SprintProgress sprint={item} />
                </li>
              ))}
            </ul>
          ) : (
            <p>No sprints on this page.</p>
          )}
          <div className="workspace-actions">
            {cursor && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setCursor(undefined);
                  retry();
                }}
              >
                First sprint page
              </button>
            )}
            {resource.data.next_cursor && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setCursor(resource.data.next_cursor ?? undefined);
                  retry();
                }}
              >
                More sprints
              </button>
            )}
            {resource.data.actions.create_sprint && !creating && (
              <button type="button" onClick={() => setCreating(true)}>
                New sprint
              </button>
            )}
          </div>
        </>
      )}
      {message && <p role="status">{message}</p>}
      {creating && (
        <SprintForm
          cancel={() => setCreating(false)}
          save={async (data, signal) => {
            try {
              await tasksApi.createSprint(scope, data, signal);
              if (!signal.aborted) {
                setCreating(false);
                setMessage("Sprint created.");
                setCursor(undefined);
                retry();
              }
            } catch (error) {
              if (!signal.aborted) {
                setMessage(
                  "Sprint list refreshed. Check for the sprint before submitting again.",
                );
                retry();
              }
              throw error;
            }
          }}
        />
      )}
    </section>
  );
}

export function SelectedSprint({
  sprint,
  reconcile,
}: {
  sprint: Sprint;
  reconcile: (sprint?: Sprint) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [feedback, setFeedback] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const submission = useSubmission();
  useEffect(() => {
    if (feedback) heading.current?.focus();
  }, [feedback]);
  async function mutate(
    run: () => Promise<Sprint>,
    signal: AbortSignal,
    message: string,
  ) {
    try {
      const result = await run();
      if (!signal.aborted) {
        setEditing(false);
        setFeedback(message);
        reconcile(result);
      }
    } catch (error) {
      if (!signal.aborted)
        await tasksApi
          .sprint(sprint.id, signal)
          .then(reconcile, () => reconcile());
      throw error;
    }
  }
  return (
    <section className="tile workspace-flow" aria-label="Selected sprint">
      <div className="heading-row">
        <h2 ref={heading} tabIndex={-1}>
          {sprint.name}
        </h2>
        <span>{sprintLabel[sprint.status]}</span>
      </div>
      <p>
        {sprint.start_date} to {sprint.end_date}
      </p>
      <SprintProgress sprint={sprint} />
      {sprint.status === "closed" && <p>Closed sprint · read only</p>}
      {feedback && <p role="status">{feedback}</p>}
      {submission.error && <Notice error>{submission.error}</Notice>}
      {editing && sprint.actions.edit && (
        <SprintForm
          sprint={sprint}
          cancel={() => setEditing(false)}
          save={(data, signal) =>
            mutate(
              () => tasksApi.editSprint(sprint, data, signal),
              signal,
              "Sprint updated.",
            )
          }
        />
      )}
      <div className="workspace-actions">
        {sprint.actions.edit && !editing && (
          <button
            type="button"
            className="secondary"
            onClick={() => setEditing(true)}
          >
            Edit sprint
          </button>
        )}
        {sprint.actions.activate && (
          <button
            type="button"
            disabled={submission.pending || editing}
            onClick={() =>
              void submission.run((signal) =>
                mutate(
                  () =>
                    tasksApi.editSprint(sprint, { status: "active" }, signal),
                  signal,
                  "Sprint activated.",
                ),
              )
            }
          >
            Activate sprint
          </button>
        )}
        {sprint.actions.close && (
          <Confirm
            label="Close sprint"
            subject={sprint.name}
            description="Unfinished work will move to the unscheduled Backlog column. Done tasks and the current progress counts will stay with this sprint."
            disabled={editing}
            action={(signal) =>
              mutate(
                () => tasksApi.closeSprint(sprint, signal),
                signal,
                "Sprint closed. Unfinished work moved to backlog.",
              )
            }
          />
        )}
      </div>
    </section>
  );
}
