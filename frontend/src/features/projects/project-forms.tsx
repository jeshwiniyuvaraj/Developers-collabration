import { useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { z } from "zod";
import {
  Field,
  focusInvalid,
  Notice,
  useSubmission,
  value,
} from "../../components/common/form";
import { SelectField } from "../workspaces/workspace-controls";
import { milestoneStatus, projectStatus } from "./projects-api";
import type {
  MilestoneFields,
  MilestoneStatus,
  ProjectFields,
  ProjectStatus,
} from "./projects-api";

export const statusLabel: Record<ProjectStatus, string> = {
  planned: "Planned",
  in_progress: "In progress",
  on_hold: "On hold",
  completed: "Completed",
};
const projectNext: Record<ProjectStatus, ProjectStatus[]> = {
  planned: ["in_progress", "on_hold"],
  in_progress: ["on_hold", "completed"],
  on_hold: ["planned", "in_progress"],
  completed: ["in_progress"],
};
const milestoneNext: Record<MilestoneStatus, MilestoneStatus[]> = {
  planned: ["in_progress", "completed"],
  in_progress: ["planned", "completed"],
  completed: ["in_progress"],
};
const control = /[\p{Cc}\p{Cs}]/u;
const normalized = (text: string) => text.trim().normalize("NFC");
const nameValid = (text: string) =>
  !control.test(text) &&
  [...normalized(text)].length >= 2 &&
  [...normalized(text)].length <= 100;
export const dateValid = (text: string) =>
  z.iso.date().safeParse(text).success && !text.startsWith("0000");

function FormActions({
  pending,
  onCancel,
}: {
  pending: boolean;
  onCancel: () => void;
}) {
  return (
    <div className="workspace-actions">
      <button type="submit" disabled={pending}>
        {pending ? "Saving…" : "Save"}
      </button>
      <button
        type="button"
        className="secondary"
        disabled={pending}
        onClick={onCancel}
      >
        Cancel
      </button>
    </div>
  );
}

export function ProjectForm({
  initial,
  save,
  onCancel,
}: {
  initial?: ProjectFields;
  save: (fields: ProjectFields, signal: AbortSignal) => Promise<void>;
  onCancel: () => void;
}) {
  const submission = useSubmission();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const descriptionId = useId();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const name = value(fields, "name");
    const description = normalized(
      value(fields, "description").replace(/\r\n?/g, "\n"),
    );
    const deadline = value(fields, "deadline");
    const status = projectStatus.safeParse(
      value(fields, "status") || "planned",
    );
    const issues: Record<string, string> = {};
    if (!nameValid(name)) issues.name = "Enter a name with 2–100 characters.";
    if (
      [...description].length > 2000 ||
      control.test(description.replace(/[\t\n]/g, ""))
    )
      issues.description = "Enter plain text within 2,000 characters.";
    if (deadline && !dateValid(deadline))
      issues.deadline = "Enter a valid calendar date.";
    setErrors(issues);
    if (Object.keys(issues).length || !status.success)
      return focusInvalid(form, issues);
    const body = {
      name: normalized(name),
      description: description || null,
      deadline: deadline || null,
      status: status.data,
    };
    void submission.run((signal) => save(body, signal));
  }
  return (
    <form className="workspace-flow tile" onSubmit={submit}>
      <h2 ref={heading} tabIndex={-1}>
        {initial ? "Edit project" : "Create project"}
      </h2>
      {submission.error && <Notice error>{submission.error}</Notice>}
      <Field
        name="name"
        label="Project name"
        defaultValue={initial?.name}
        error={errors.name}
        required
      />
      <div className="field">
        <label htmlFor={descriptionId}>Description (optional)</label>
        <textarea
          id={descriptionId}
          name="description"
          defaultValue={initial?.description ?? ""}
          rows={4}
          aria-invalid={Boolean(errors.description)}
          aria-describedby={
            errors.description ? `${descriptionId}-error` : undefined
          }
        />
        {errors.description && (
          <span className="error-text" id={`${descriptionId}-error`}>
            {errors.description}
          </span>
        )}
      </div>
      <Field
        name="deadline"
        label="Deadline (optional)"
        type="date"
        min="0001-01-01"
        max="9999-12-31"
        defaultValue={initial?.deadline ?? ""}
        error={errors.deadline}
      />
      {initial ? (
        <SelectField name="status" label="Status" defaultValue={initial.status}>
          {[initial.status, ...projectNext[initial.status]].map((status) => (
            <option key={status} value={status}>
              {statusLabel[status]}
            </option>
          ))}
        </SelectField>
      ) : (
        <p className="hint">Initial status: Planned</p>
      )}
      <FormActions pending={submission.pending} onCancel={onCancel} />
    </form>
  );
}

export function MilestoneForm({
  initial,
  deadline,
  save,
  onCancel,
}: {
  initial?: MilestoneFields;
  deadline: string | null;
  save: (fields: MilestoneFields, signal: AbortSignal) => Promise<void>;
  onCancel: () => void;
}) {
  const submission = useSubmission();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, []);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [due, setDue] = useState(initial?.due_date ?? "");
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const title = value(fields, "title");
    const status = milestoneStatus.safeParse(
      value(fields, "status") || "planned",
    );
    const issues: Record<string, string> = {};
    if (!nameValid(title))
      issues.title = "Enter a title with 2–100 characters.";
    if (!dateValid(due)) issues.due_date = "Enter a valid calendar date.";
    setErrors(issues);
    if (Object.keys(issues).length || !status.success)
      return focusInvalid(form, issues);
    const body = {
      title: normalized(title),
      due_date: due,
      status: status.data,
    };
    void submission.run((signal) => save(body, signal));
  }
  return (
    <form className="workspace-flow tile" onSubmit={submit}>
      <h2 ref={heading} tabIndex={-1}>
        {initial ? "Edit milestone" : "Create milestone"}
      </h2>
      {submission.error && <Notice error>{submission.error}</Notice>}
      <Field
        name="title"
        label="Title"
        defaultValue={initial?.title}
        error={errors.title}
        required
      />
      <Field
        name="due_date"
        label="Due date"
        type="date"
        min="0001-01-01"
        max="9999-12-31"
        value={due}
        onChange={(event) => setDue(event.target.value)}
        error={errors.due_date}
        required
        hint={
          deadline && due > deadline
            ? "This due date is after the project deadline."
            : undefined
        }
      />
      {initial ? (
        <SelectField name="status" label="Status" defaultValue={initial.status}>
          {[initial.status, ...milestoneNext[initial.status]].map((status) => (
            <option key={status} value={status}>
              {statusLabel[status]}
            </option>
          ))}
        </SelectField>
      ) : (
        <p className="hint">Initial status: Planned</p>
      )}
      <FormActions pending={submission.pending} onCancel={onCancel} />
    </form>
  );
}
