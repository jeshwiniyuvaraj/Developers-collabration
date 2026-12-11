import { useCallback, useId, useState } from "react";
import type { FormEvent } from "react";
import {
  Field,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { projectsApi } from "../projects/projects-api";
import { PagedItems, SelectField } from "../workspaces/workspace-controls";
import {
  priorityLabel,
  statusLabel,
  taskPriority,
  taskStatus,
} from "./tasks-api";
import type { Priority, Status, Task, TaskDraft } from "./tasks-api";

const transitions: Record<Status, Status[]> = {
  backlog: ["backlog", "todo"],
  todo: ["todo", "backlog", "in_progress", "done"],
  in_progress: ["in_progress", "todo", "done"],
  done: ["done", "in_progress"],
};
export const destinations = (current: Status) =>
  taskStatus.options.filter((status) => transitions[current].includes(status));

export function RosterField({
  project,
  selected,
  onChange,
  filter,
}: {
  project: string;
  selected: string;
  onChange: (id: string) => void;
  filter?: boolean;
}) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi.members(project, cursor, signal),
    [project],
  );
  function picker(items: Awaited<ReturnType<typeof load>>["items"]) {
    return (
      <SelectField
        label={filter ? "Filter by assignee" : "Assignee"}
        value={selected}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        <option value="">{filter ? "Any assignee" : "Unassigned"}</option>
        {filter && <option value="unassigned">Unassigned</option>}
        {selected &&
          selected !== "unassigned" &&
          !items.some((item) => item.user_id === selected) && (
            <option value={selected}>Selected project member</option>
          )}
        {items.map((item) => (
          <option key={item.user_id} value={item.user_id}>
            {item.display_name}
          </option>
        ))}
      </SelectField>
    );
  }
  return (
    <>
      <PagedItems
        load={load}
        empty="No project members on this page."
        render={picker}
      />
      {selected && (
        <button
          type="button"
          className="secondary"
          onClick={() => onChange("")}
        >
          Clear assignee
        </button>
      )}
    </>
  );
}

type Draft = TaskDraft & { status: Status };
export function TaskForm({
  project,
  task,
  onSave,
  onCancel,
}: {
  project: string;
  task?: Task;
  onSave: (draft: Draft, signal: AbortSignal) => Promise<void>;
  onCancel: () => void;
}) {
  const [assignee, setAssignee] = useState(task?.assignee_id ?? "");
  const [validation, setValidation] = useState("");
  const notes = useId();
  const submission = useSubmission();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const title = value(form, "title").trim();
    const description = value(form, "description").trim();
    const status = taskStatus.safeParse(
      value(form, "status") || task?.status || "backlog",
    );
    const priority = taskPriority.safeParse(
      value(form, "priority") || task?.priority || "medium",
    );
    if (
      ([...title].length < 2 && (!task || task.actions.edit_details)) ||
      [...title].length > 150 ||
      [...description].length > 3000 ||
      !status.success ||
      !priority.success
    ) {
      setValidation(
        "Enter a title of 2–150 characters and a description of at most 3,000 characters.",
      );
      return;
    }
    setValidation("");
    void submission.run((signal) =>
      onSave(
        {
          title,
          description: description || null,
          assignee_id: assignee || null,
          priority: priority.data,
          status: status.data,
          due_date: value(form, "due_date") || null,
        },
        signal,
      ),
    );
  }
  return (
    <form className="tile workspace-flow task-edit" onSubmit={submit}>
      <fieldset disabled={submission.pending}>
        <legend>{task ? "Edit task" : "New task"}</legend>
        {(!task || task.actions.edit_details) && (
          <>
            <Field
              label="Title"
              name="title"
              defaultValue={task?.title}
              required
              autoFocus
            />
            <div className="field">
              <label htmlFor={notes}>Description</label>
              <textarea
                id={notes}
                name="description"
                rows={4}
                defaultValue={task?.description ?? ""}
              />
            </div>
          </>
        )}
        {(!task || task.actions.assign) && (
          <RosterField
            project={project}
            selected={assignee}
            onChange={setAssignee}
          />
        )}
        {(!task || task.actions.edit_schedule_priority) && (
          <>
            <SelectField
              name="priority"
              label="Priority"
              defaultValue={task?.priority ?? "medium"}
            >
              {taskPriority.options.map((priority: Priority) => (
                <option key={priority} value={priority}>
                  {priorityLabel[priority]}
                </option>
              ))}
            </SelectField>
            <Field
              type="date"
              label="Due date"
              name="due_date"
              defaultValue={task?.due_date ?? ""}
            />
          </>
        )}
        {(!task || task.actions.move_status) && (
          <SelectField
            name="status"
            label="Status"
            defaultValue={task?.status ?? "backlog"}
          >
            {(task
              ? destinations(task.status)
              : (["backlog", "todo"] as const)
            ).map((status) => (
              <option key={status} value={status}>
                {statusLabel[status]}
              </option>
            ))}
          </SelectField>
        )}
      </fieldset>
      {(validation || submission.error) && (
        <Notice error>{validation || submission.error}</Notice>
      )}
      <div className="workspace-actions">
        <button type="submit" disabled={submission.pending}>
          {submission.pending ? "Saving…" : task ? "Save task" : "Create task"}
        </button>
        <button
          className="secondary"
          type="button"
          onClick={onCancel}
          disabled={submission.pending}
        >
          Cancel
        </button>
      </div>
    </form>
  );
}
