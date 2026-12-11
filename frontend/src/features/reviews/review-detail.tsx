import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { z } from "zod";
import { Notice } from "../../components/common/form";
import { ApiError, errorMessage, isAbort } from "../../services/api";
import { dateLabel } from "../workspaces/workspace-controls";
import { ChangedFiles } from "./review-diff";
import {
  Assignments,
  GitHubReviewIdentity,
  SubmissionForm,
  SubmissionRecovery,
} from "./review-forms";
import { reviewApi, reviewQueuePath, statusLabel } from "./reviews-api";
import type { Detail, DiffPage } from "./reviews-api";
import "./reviews.css";

const concealed = new Set([
  "REPOSITORY_RESOURCE_NOT_FOUND",
  "REPOSITORY_ACCESS_REVOKED",
  "AUTHENTICATION_REQUIRED",
  "PROJECT_RESOURCE_NOT_FOUND",
]);
const statusNames: Record<string, string> = {
  APPROVED: "Approved",
  CHANGES_REQUESTED: "Changes requested",
  COMMENTED: "Commented",
  DISMISSED: "Dismissed",
};
function ReviewDetail({ id }: { id: string }) {
  const [detail, setDetail] = useState<Detail>();
  const [revision, setRevision] = useState<DiffPage>();
  const [comparison, setComparison] = useState(0);
  const [version, setVersion] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState("");
  const [credentialReady, setCredentialReady] = useState(false);
  const activeRead = useRef<AbortController | null>(null);
  const refresh = useCallback(() => {
    setCursor(undefined);
    setVersion((value) => value + 1);
  }, []);
  const onAccessLoss = useCallback((error: unknown) => {
    if (
      error instanceof ApiError &&
      error.code === "GITHUB_REAUTHORIZATION_REQUIRED"
    )
      setCredentialReady(false);
    if (error instanceof ApiError && concealed.has(error.code)) {
      activeRead.current?.abort();
      setDetail(undefined);
      setRevision(undefined);
      setError(error.message);
    }
  }, []);
  const reloadComparison = useCallback(() => {
    setRevision(undefined);
    setComparison((value) => value + 1);
    refresh();
  }, [refresh]);
  useEffect(() => {
    const controller = new AbortController();
    activeRead.current = controller;
    void reviewApi
      .detail(id, cursor, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        setDetail(data);
        setError("");
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted || isAbort(failure)) return;
        setError(errorMessage(failure));
        onAccessLoss(failure);
      });
    return () => {
      controller.abort();
      if (activeRead.current === controller) activeRead.current = null;
    };
  }, [id, cursor, version, onAccessLoss]);
  if (!detail)
    return (
      <div className="review-page">
        <Link to="/reviews">Back to reviews</Link>
        {error ? (
          <>
            <Notice error>{error}</Notice>
            <button type="button" onClick={refresh}>
              Reload pull request
            </button>
          </>
        ) : (
          <div className="list-loading" role="status">
            Loading pull request…
            <span className="loading-line" aria-hidden="true" />
          </div>
        )}
      </div>
    );
  const { pull_request: pr, repository, review_status: status } = detail;
  return (
    <div className="review-page">
      <Link
        to={reviewQueuePath(repository.workspace_id, repository.project_id)}
      >
        Back to review queue
      </Link>
      <header className="review-header">
        <p>
          {repository.full_name} #{pr.number}
        </p>
        <h1>{pr.title || "Untitled pull request"}</h1>
        <div className="review-actions">
          <span className="review-badge">{pr.state}</span>
          <span className="review-badge" data-state={status.state}>
            {statusLabel[status.state]}
          </span>
          {status.freshness.state !== "current" && (
            <span>Review coverage {status.freshness.state}</span>
          )}
        </div>
        <p>
          <code>{pr.head_ref}</code> into <code>{pr.base_ref}</code> ·{" "}
          {pr.author_github_id
            ? "GitHub account #" + pr.author_github_id
            : "Author unavailable"}
        </p>
        {status.freshness.as_of && (
          <p>Review coverage observed {dateLabel(status.freshness.as_of)}</p>
        )}
      </header>
      {detail.archived && <Notice>This archived project is read-only.</Notice>}
      {error && <Notice error>{error}</Notice>}
      {(detail.actions.comment || detail.actions.review) && (
        <GitHubReviewIdentity onAvailability={setCredentialReady} />
      )}
      <Assignments
        detail={detail}
        refresh={refresh}
        onAccessLoss={onAccessLoss}
      />
      <ChangedFiles
        key={comparison}
        id={id}
        enabled={detail.actions.files}
        onRevision={setRevision}
        onAccessLoss={onAccessLoss}
      />
      {detail.actions.comment && (
        <SubmissionForm
          id={id}
          kind="comment"
          credentialReady={credentialReady}
          revision={undefined}
          onStale={reloadComparison}
          onConfirmed={refresh}
          onAccessLoss={onAccessLoss}
        />
      )}
      {detail.actions.review && (
        <SubmissionForm
          id={id}
          kind="review"
          credentialReady={credentialReady}
          revision={revision}
          onStale={reloadComparison}
          onConfirmed={refresh}
          onAccessLoss={onAccessLoss}
        />
      )}
      {detail.unresolved.length > 0 && (
        <section className="tile review-panel">
          <h2>Unresolved submissions</h2>
          {detail.unresolved.map((receipt) => (
            <SubmissionRecovery
              key={receipt.id}
              id={receipt}
              onAccessLoss={onAccessLoss}
            />
          ))}
        </section>
      )}
      <section className="tile review-panel">
        <div className="heading-row">
          <h2>Review history</h2>
          <button className="secondary" type="button" onClick={refresh}>
            Refresh history
          </button>
        </div>
        {detail.items.length === 0 && (
          <p>
            {status.freshness.state === "current"
              ? "No confirmed reviews."
              : "No confirmed reviews are currently available in CodeSync."}
          </p>
        )}
        <ul className="review-history">
          {detail.items.map((item) => (
            <li key={item.id}>
              <strong>{statusNames[item.state] ?? item.state}</strong> · GitHub
              account #{item.reviewer_github_id} ·{" "}
              <time dateTime={item.submitted_at}>
                {dateLabel(item.submitted_at)}
              </time>
              {item.commit_sha && (
                <p>
                  Commit <code>{item.commit_sha}</code>
                  {item.commit_sha !== pr.head_sha
                    ? " · Previous revision"
                    : ""}
                </p>
              )}
              {item.body && <p className="review-body">{item.body}</p>}
            </li>
          ))}
        </ul>
        {detail.next_cursor && (
          <button
            className="secondary"
            type="button"
            onClick={() => setCursor(detail.next_cursor ?? undefined)}
          >
            Next reviews
          </button>
        )}
      </section>
    </div>
  );
}

export function ReviewDetailPage() {
  const id = z.uuid().safeParse(useParams().id).data;
  return id ? (
    <ReviewDetail key={id} id={id} />
  ) : (
    <Notice error>This pull request is unavailable.</Notice>
  );
}
