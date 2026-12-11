import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent, ReactNode } from "react";
import { Notice } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { ApiError, errorMessage, isAbort } from "../../services/api";
import { projectsApi } from "../projects/projects-api";
import { PagedItems, SelectField } from "../workspaces/workspace-controls";
import { reviewApi } from "./reviews-api";
import { useRetryDelay } from "./use-retry-delay";
import type {
  Detail,
  DiffPage,
  Intent,
  Receipt,
  ReviewEvent,
} from "./reviews-api";

function useAction() {
  const controller = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const cooldown = useRetryDelay();
  useEffect(() => () => controller.current?.abort(), []);
  async function run(
    action: (signal: AbortSignal) => Promise<void>,
    onError?: (error: unknown) => void,
  ) {
    if (controller.current || cooldown.blocked) return;
    const active = new AbortController();
    controller.current = active;
    setPending(true);
    setNotice("");
    try {
      await action(active.signal);
    } catch (error) {
      if (!active.signal.aborted && !isAbort(error)) {
        setNotice(errorMessage(error));
        cooldown.observe(error);
        onError?.(error);
      }
    } finally {
      if (!active.signal.aborted) setPending(false);
      controller.current = null;
    }
  }
  return { run, pending, notice, blocked: cooldown.blocked };
}

export function GitHubReviewIdentity({
  onAvailability,
}: { onAvailability?: (available: boolean) => void } = {}) {
  const [version, setVersion] = useState(0);
  const load = useCallback(
    (signal: AbortSignal) => reviewApi.identity(signal),
    [],
  );
  return (
    <GitHubIdentityControls
      key={version}
      load={load}
      refresh={() => setVersion((value) => value + 1)}
      onAvailability={onAvailability}
    />
  );
}

function GitHubIdentityControls({
  load,
  refresh,
  onAvailability,
}: {
  load: typeof reviewApi.identity;
  refresh: () => void;
  onAvailability?: ((available: boolean) => void) | undefined;
}) {
  const { resource } = useResource(load);
  const action = useAction();
  const data = resource.state === "ready" ? resource.data : undefined;
  const connected = Boolean(data?.github_user_id);
  const [expired, setExpired] = useState(false);
  const usable =
    connected &&
    !expired &&
    Boolean(data?.expires_at && Date.parse(data.expires_at) > Date.now());
  const expires = data?.expires_at;
  useEffect(() => {
    if (!expires) return;
    const timeout = window.setTimeout(
      () => setExpired(true),
      Math.max(0, Date.parse(expires) - Date.now()),
    );
    return () => window.clearTimeout(timeout);
  }, [expires]);
  useEffect(() => onAvailability?.(usable), [usable, onAvailability]);
  return (
    <div className="review-actions">
      {connected && (
        <span>
          {usable ? "GitHub connected" : "GitHub authorization expired"} ·
          account #{data?.github_user_id}
        </span>
      )}
      {resource.state === "ready" && (
        <button
          type="button"
          className="secondary"
          disabled={action.pending || action.blocked}
          onClick={() =>
            void action.run(async (signal) => {
              const { url } = await reviewApi.link(signal);
              window.location.assign(url);
            })
          }
        >
          {connected ? "Reauthorize GitHub" : "Connect GitHub for reviews"}
        </button>
      )}
      {connected && (
        <button
          type="button"
          className="secondary"
          disabled={action.pending || action.blocked}
          onClick={() =>
            void action.run(async (signal) => {
              await reviewApi.unlink(signal);
              onAvailability?.(false);
              refresh();
            })
          }
        >
          Disconnect GitHub
        </button>
      )}
      {action.notice && <Notice error>{action.notice}</Notice>}
      {resource.state === "error" && <Notice error>{resource.error}</Notice>}
    </div>
  );
}

function ReviewDialog({
  label,
  children,
  close,
}: {
  label: string;
  children: ReactNode;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  return (
    <dialog
      className="repo-dialog review-dialog"
      aria-label={label}
      ref={dialog}
      onCancel={(event) => {
        event.preventDefault();
        dialog.current?.close();
        close();
      }}
    >
      <h3>{label}</h3>
      {children}
      <button
        type="button"
        className="secondary"
        onClick={() => {
          dialog.current?.close();
          close();
        }}
      >
        Cancel
      </button>
    </dialog>
  );
}

export function Assignments({
  detail,
  refresh,
  onAccessLoss,
}: {
  detail: Detail;
  refresh: () => void;
  onAccessLoss: (error: unknown) => void;
}) {
  const id = detail.pull_request.id;
  const project = detail.repository.project_id;
  const [show, setShow] = useState(false);
  const [selected, setSelected] = useState("");
  const [notice, setNotice] = useState("");
  const launcher = useRef<HTMLButtonElement>(null);
  const action = useAction();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi.members(project, cursor, signal),
    [project],
  );
  function close() {
    setShow(false);
    launcher.current?.focus();
  }
  return (
    <section className="tile review-panel">
      <div className="heading-row">
        <h2>Reviewers</h2>
        {detail.actions.assign && (
          <button
            ref={launcher}
            type="button"
            className="secondary"
            onClick={() => {
              setSelected("");
              setShow(true);
            }}
          >
            Assign reviewer
          </button>
        )}
      </div>
      {notice && <Notice>{notice}</Notice>}
      {!show && action.notice && <Notice error>{action.notice}</Notice>}
      {detail.assignments.length ? (
        <ul className="review-list">
          {detail.assignments.map((item) => (
            <li key={item.reviewer_id}>
              <span>{item.display_name}</span>
              {detail.actions.assign && (
                <button
                  type="button"
                  className="secondary"
                  disabled={action.pending}
                  aria-label={"Remove " + item.display_name}
                  onClick={() =>
                    void action.run(async (signal) => {
                      await reviewApi.remove(id, item.reviewer_id, signal);
                      setNotice("Reviewer removed.");
                      refresh();
                    }, onAccessLoss)
                  }
                >
                  Remove
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p>No assigned reviewers.</p>
      )}
      {show && (
        <ReviewDialog label="Assign reviewer" close={close}>
          {action.notice && <Notice error>{action.notice}</Notice>}
          <PagedItems
            load={load}
            empty="No project members are available."
            render={(members) => {
              const available = members.filter(
                (member) =>
                  !detail.assignments.some(
                    (item) => item.reviewer_id === member.user_id,
                  ),
              );
              return available.length ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (
                      !available.some((member) => member.user_id === selected)
                    )
                      return;
                    void action.run(async (signal) => {
                      await reviewApi.assign(id, selected, signal);
                      setNotice("Reviewer assignment saved.");
                      close();
                      refresh();
                    }, onAccessLoss);
                  }}
                >
                  <SelectField
                    label="Project member"
                    value={
                      available.some((member) => member.user_id === selected)
                        ? selected
                        : ""
                    }
                    onChange={(event) => setSelected(event.currentTarget.value)}
                    required
                  >
                    <option value="">Select a project member</option>
                    {available.map((member) => (
                      <option key={member.user_id} value={member.user_id}>
                        {member.display_name}
                      </option>
                    ))}
                  </SelectField>
                  <button type="submit" disabled={action.pending || !selected}>
                    Assign reviewer
                  </button>
                </form>
              ) : (
                <p>Everyone on this page is already assigned.</p>
              );
            }}
          />
        </ReviewDialog>
      )}
    </section>
  );
}

function statusText(receipt: Receipt) {
  switch (receipt.status) {
    case "confirmed":
      return receipt.revision_observation === "moved"
        ? "Confirmed on an earlier comparison."
        : "GitHub confirmed your submission.";
    case "pending":
      return "GitHub submission is pending.";
    case "rejected":
      return "GitHub rejected this submission.";
    case "outcome_unknown":
      return "GitHub may have accepted this submission. Check its status before submitting again.";
  }
}

export function SubmissionRecovery({
  id,
  onAccessLoss,
  onResult,
}: {
  id: Receipt;
  onAccessLoss: (error: unknown) => void;
  onResult?: (receipt: Receipt) => void;
}) {
  const [receipt, setReceipt] = useState(id);
  const action = useAction();
  return (
    <div className="review-recovery">
      <p role="status">
        {receipt.operation === "comment" ? "Conversation comment" : "Review"} ·{" "}
        {statusText(receipt)}
      </p>
      {["pending", "outcome_unknown"].includes(receipt.status) && (
        <button
          type="button"
          className="secondary"
          disabled={action.pending}
          onClick={() =>
            void action.run(async (signal) => {
              const result = await reviewApi.recover(receipt.id, signal);
              setReceipt(result);
              onResult?.(result);
            }, onAccessLoss)
          }
        >
          Check submission status
        </button>
      )}
      {action.notice && <Notice error>{action.notice}</Notice>}
    </div>
  );
}

type Attempt = { key: string; input: Intent };
const definitive = new Set([
  "VALIDATION_ERROR",
  "CSRF_REJECTED",
  "REVIEW_REVISION_STALE",
  "GITHUB_REAUTHORIZATION_REQUIRED",
  "GITHUB_ACTION_DENIED",
  "GITHUB_ACTION_REJECTED",
  "GITHUB_RATE_LIMITED",
  "PROJECT_ACTION_DENIED",
  "PR_NOT_OPEN",
  "PROJECT_ARCHIVED",
  "REPOSITORY_RESOURCE_NOT_FOUND",
  "REPOSITORY_ACCESS_REVOKED",
  "RATE_LIMITED",
  "IDEMPOTENCY_CONFLICT",
  "REVIEW_SUBMISSION_IN_PROGRESS",
  "REVIEW_OUTCOME_UNRESOLVED",
]);

export function SubmissionForm({
  id,
  kind,
  revision,
  credentialReady,
  onStale,
  onConfirmed,
  onAccessLoss,
}: {
  id: string;
  kind: "review" | "comment";
  revision: DiffPage | undefined;
  credentialReady: boolean;
  onStale: () => void;
  onConfirmed: () => void;
  onAccessLoss: (error: unknown) => void;
}) {
  const [event, setEvent] = useState<ReviewEvent>("COMMENT");
  const [body, setBody] = useState("");
  const [confirm, setConfirm] = useState<Attempt | null>(null);
  const [uncertain, setUncertain] = useState<Attempt | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [problem, setProblem] = useState("");
  const problemId = useId();
  const action = useAction();
  const launcher = useRef<HTMLButtonElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const review = kind === "review";
  const locked =
    action.pending ||
    action.blocked ||
    Boolean(uncertain) ||
    receipt?.status === "pending" ||
    receipt?.status === "outcome_unknown";
  const requiresBody = !review || event !== "APPROVE";
  function send(attempt: Attempt) {
    setConfirm(null);
    launcher.current?.focus();
    void action.run(
      async (signal) => {
        const result = await reviewApi.submit(
          id,
          kind,
          attempt.key,
          attempt.input,
          signal,
        );
        setReceipt(result);
        setUncertain(null);
        if (result.status === "confirmed") {
          setBody("");
          onConfirmed();
        }
      },
      (error) => {
        onAccessLoss(error);
        if (error instanceof ApiError && error.code === "REVIEW_REVISION_STALE")
          onStale();
        if (!(error instanceof ApiError) || !definitive.has(error.code))
          setUncertain(attempt);
        else setUncertain(null);
      },
    );
  }
  function submit(value: FormEvent<HTMLFormElement>) {
    value.preventDefault();
    if (locked || !credentialReady) return;
    if (
      (requiresBody && !body.trim()) ||
      (body.length > 0 && !body.trim()) ||
      new TextEncoder().encode(body).length > 16384
    ) {
      setProblem("Enter a nonblank message up to 16 KiB.");
      field.current?.focus();
      return;
    }
    setProblem("");
    const key = crypto.randomUUID();
    if (review && revision)
      setConfirm({
        key,
        input: {
          event,
          ...(body ? { body } : {}),
          expected_head_sha: revision.head_sha,
          expected_base_sha: revision.base_sha,
        },
      });
    if (!review) send({ key, input: { body } });
  }
  return (
    <section className="tile review-panel">
      <h2>{review ? "Submit a review" : "Conversation comment"}</h2>
      {review && !revision && (
        <p>Load the changed files before submitting a review.</p>
      )}
      {!credentialReady && (
        <p>Connect or reauthorize GitHub before submitting.</p>
      )}
      <form onSubmit={submit}>
        <fieldset disabled={locked}>
          {review && (
            <SelectField
              label="Review decision"
              value={event}
              onChange={(change) => {
                const next = change.currentTarget.value;
                if (
                  next === "APPROVE" ||
                  next === "REQUEST_CHANGES" ||
                  next === "COMMENT"
                )
                  setEvent(next);
              }}
            >
              <option value="COMMENT">Comment</option>
              <option value="APPROVE">Approve</option>
              <option value="REQUEST_CHANGES">Request changes</option>
            </SelectField>
          )}
          <label>
            {review ? "Review body" : "Comment body"}
            <textarea
              ref={field}
              rows={4}
              value={body}
              onChange={(change) => setBody(change.currentTarget.value)}
              aria-invalid={Boolean(problem)}
              aria-describedby={problem ? problemId : undefined}
            />
          </label>
          <button
            ref={launcher}
            type="submit"
            disabled={!credentialReady || (review && !revision)}
          >
            {review ? "Review and confirm" : "Send comment"}
          </button>
        </fieldset>
      </form>
      {problem && (
        <div id={problemId}>
          <Notice error>{problem}</Notice>
        </div>
      )}
      {action.pending && <p role="status">Submitting to GitHub…</p>}
      {action.notice && <Notice error>{action.notice}</Notice>}
      {uncertain && (
        <div className="review-recovery">
          <p role="status">
            The result was lost. Check the original submission before trying
            again.
          </p>
          <button
            type="button"
            className="secondary"
            disabled={action.pending}
            onClick={() => send(uncertain)}
          >
            Check original submission
          </button>
        </div>
      )}
      {receipt && (
        <SubmissionRecovery
          key={receipt.id}
          id={receipt}
          onAccessLoss={onAccessLoss}
          onResult={(value) => {
            setReceipt(value);
            if (value.status === "confirmed") {
              setBody("");
              onConfirmed();
            }
          }}
        />
      )}
      {confirm && (
        <ReviewDialog
          label={
            event === "APPROVE"
              ? "Confirm approval"
              : event === "REQUEST_CHANGES"
                ? "Confirm request for changes"
                : "Confirm review comment"
          }
          close={() => {
            setConfirm(null);
            launcher.current?.focus();
          }}
        >
          {"expected_head_sha" in confirm.input && (
            <p>
              Commit <code>{confirm.input.expected_head_sha}</code>
            </p>
          )}
          <button
            type="button"
            disabled={
              !revision ||
              !("expected_head_sha" in confirm.input) ||
              confirm.input.expected_head_sha !== revision.head_sha ||
              confirm.input.expected_base_sha !== revision.base_sha
            }
            onClick={() => send(confirm)}
          >
            Confirm review
          </button>
        </ReviewDialog>
      )}
    </section>
  );
}
