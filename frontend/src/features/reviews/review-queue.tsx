import { useCallback, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { z } from "zod";
import { Notice } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { projectsApi } from "../projects/projects-api";
import { repoApi } from "../repositories/repositories-api";
import { PagedItems, SelectField } from "../workspaces/workspace-controls";
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import { GitHubReviewIdentity } from "./review-forms";
import {
  reviewApi,
  reviewQueuePath,
  statusLabel,
  statuses,
} from "./reviews-api";
import "./reviews.css";

function ProjectPicker({
  workspace,
  project,
}: {
  workspace: string;
  project: string | undefined;
}) {
  const [, setParams] = useSearchParams();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi.list(workspace, { archive_state: "all" }, cursor, signal),
    [workspace],
  );
  return (
    <PagedItems
      load={load}
      empty="No projects are available."
      render={(items) => (
        <SelectField
          label="Project"
          value={
            typeof project === "string" &&
            items.some((item) => item.id === project)
              ? project
              : ""
          }
          onChange={(event) =>
            setParams({
              workspace_id: workspace,
              project_id: event.currentTarget.value,
            })
          }
        >
          <option value="">Select a project</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
              {item.archive_state === "archived" ? " (archived)" : ""}
            </option>
          ))}
        </SelectField>
      )}
    />
  );
}

function RepositoryPicker({
  workspace,
  project,
  change,
  value,
}: {
  workspace: string;
  project: string;
  change: (value: string) => void;
  value: string;
}) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      repoApi.list(
        { workspace_id: workspace, project_id: project },
        cursor,
        signal,
      ),
    [workspace, project],
  );
  return (
    <PagedItems
      load={load}
      empty="No linked repositories."
      render={(items) => (
        <SelectField
          label="Repository"
          value={
            items.some((item) => item.id === value && item.full_name)
              ? value
              : ""
          }
          onChange={(event) => change(event.currentTarget.value)}
        >
          <option value="">All repositories</option>
          {items
            .filter((item) => item.full_name)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.full_name}
              </option>
            ))}
        </SelectField>
      )}
    />
  );
}

function QueueResults({ filters }: { filters: string }) {
  const [cursor, setCursor] = useState<string>();
  const load = useCallback(
    (signal: AbortSignal) => {
      const query = new URLSearchParams(filters);
      if (cursor) query.set("cursor", cursor);
      return reviewApi.queue(query, signal);
    },
    [cursor, filters],
  );
  const { resource, retry } = useResource(load);
  const selected = new URLSearchParams(filters);
  if (resource.state === "loading")
    return (
      <div className="list-loading" role="status">
        Loading reviews…
        <span className="loading-line" aria-hidden="true" />
      </div>
    );
  if (resource.state === "error")
    return (
      <>
        <Notice error>{resource.error}</Notice>
        <button
          type="button"
          onClick={() => {
            setCursor(undefined);
            retry();
          }}
        >
          Reload review queue
        </button>
      </>
    );
  const { items, next_cursor, freshness } = resource.data;
  return (
    <>
      {freshness.state !== "current" && (
        <Notice>
          {freshness.state === "unavailable"
            ? "Repository data is temporarily unavailable."
            : "Repository synchronization is incomplete."}
        </Notice>
      )}
      {items.length === 0 && freshness.state === "current" && (
        <p>
          {selected.get("assigned_to_me") === "true"
            ? "No active assignments match this view."
            : selected.has("q") || selected.has("review_status")
              ? "No pull requests match these filters."
              : "No pull requests in this view."}
        </p>
      )}
      <ul className="review-queue">
        {items.map(
          ({
            pull_request: pr,
            repository,
            assigned_reviewers,
            has_more_reviewers,
            review_status,
            pending_my_review,
            freshness,
          }) => (
            <li className="tile review-row" key={pr.id}>
              <div>
                <Link to={"/reviews/" + pr.id}>
                  {pr.title || "Untitled pull request"}
                </Link>
                <p>
                  {repository.full_name} #{pr.number} · {pr.state}
                </p>
                <p>
                  {assigned_reviewers.length
                    ? assigned_reviewers
                        .map((item) => item.display_name)
                        .join(", ") + (has_more_reviewers ? " and others" : "")
                    : "Unassigned"}
                </p>
              </div>
              <div>
                <span className="review-badge" data-state={review_status}>
                  {statusLabel[review_status]}
                </span>
                {pending_my_review === true && <p>Waiting for your review</p>}
                {freshness.state !== "current" && (
                  <p>Review coverage {freshness.state}</p>
                )}
              </div>
            </li>
          ),
        )}
      </ul>
      <div className="review-actions">
        <button
          className="secondary"
          type="button"
          onClick={() => {
            setCursor(undefined);
            retry();
          }}
        >
          Refresh queue
        </button>
        {next_cursor && (
          <button
            className="secondary"
            type="button"
            onClick={() => {
              setCursor(next_cursor);
              retry();
            }}
          >
            Next page
          </button>
        )}
      </div>
    </>
  );
}

export function ReviewQueuePage() {
  const [params, setParams] = useSearchParams();
  const workspace = z.uuid().safeParse(params.get("workspace_id")).data;
  const project = z.uuid().safeParse(params.get("project_id")).data;
  const filters = new URLSearchParams(params);
  filters.delete("github");
  function set(name: string, value: string) {
    const updated = new URLSearchParams(params);
    if (value) updated.set(name, value);
    else updated.delete(name);
    setParams(updated);
  }
  return (
    <div className="review-page">
      <header className="heading-row">
        <h1>Pull request reviews</h1>
        <WorkspaceSwitcher
          key={workspace}
          selected={workspace}
          destination={reviewQueuePath}
        />
      </header>
      {params.get("github") === "connected" && (
        <Notice>GitHub account connected.</Notice>
      )}
      {params.get("github") === "failed" && (
        <Notice error>
          GitHub could not verify the account. Try reconnecting.
        </Notice>
      )}
      <GitHubReviewIdentity />
      {workspace && (
        <ProjectPicker
          workspace={workspace}
          project={project}
          key={workspace}
        />
      )}
      {workspace && project && (
        <>
          <div className="review-filters">
            <RepositoryPicker
              key={workspace + project}
              workspace={workspace}
              project={project}
              value={params.get("repository_id") ?? ""}
              change={(value) => set("repository_id", value)}
            />
            <form
              className="review-actions"
              role="search"
              key={params.get("q") ?? ""}
              onSubmit={(event) => {
                event.preventDefault();
                const value = new FormData(event.currentTarget).get("q");
                if (typeof value === "string") set("q", value.trim());
              }}
            >
              <label>
                Search pull requests
                <input
                  name="q"
                  type="search"
                  defaultValue={params.get("q") ?? ""}
                  maxLength={100}
                />
              </label>
              <button className="secondary" type="submit">
                Search
              </button>
            </form>
            <SelectField
              label="PR state"
              value={params.get("state") ?? "open"}
              onChange={(event) => set("state", event.currentTarget.value)}
            >
              <option value="open">Open</option>
              <option value="closed">Closed</option>
              <option value="merged">Merged</option>
              <option value="all">All states</option>
            </SelectField>
            <SelectField
              label="Review status"
              value={params.get("review_status") ?? ""}
              onChange={(event) =>
                set("review_status", event.currentTarget.value)
              }
            >
              <option value="">Any review status</option>
              {statuses.options.map((value) => (
                <option key={value} value={value}>
                  {statusLabel[value]}
                </option>
              ))}
            </SelectField>
            <label className="review-check">
              <input
                type="checkbox"
                checked={params.get("assigned_to_me") === "true"}
                onChange={(event) =>
                  set(
                    "assigned_to_me",
                    event.currentTarget.checked ? "true" : "",
                  )
                }
              />{" "}
              Assigned to me
            </label>
          </div>
          <QueueResults key={filters.toString()} filters={filters.toString()} />
        </>
      )}
    </div>
  );
}
