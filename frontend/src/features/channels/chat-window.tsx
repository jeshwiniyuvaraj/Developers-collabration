import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { FormEvent, ReactNode } from "react";
import { Link } from "react-router-dom";
import { Notice, useSubmission } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { ApiError } from "../../services/api";
import { workspaceApi } from "../workspaces/workspaces-api";
import { dateLabel, SelectField } from "../workspaces/workspace-controls";
import { channelLabel, chatApi, chatPath, language } from "./channels-api";
import type { Content, Message } from "./channels-api";
import { unknownOutcome, useConversation } from "./use-conversation";

export function ChatDialog({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  useEffect(() => {
    const dialog = ref.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  return (
    <dialog
      className="repo-dialog chat-dialog"
      ref={ref}
      aria-labelledby={label}
      onCancel={(event) => {
        event.preventDefault();
        ref.current?.close();
        close();
      }}
    >
      <h2 id={label}>{title}</h2>
      {children}
      <button
        type="button"
        className="secondary"
        onClick={() => {
          ref.current?.close();
          close();
        }}
      >
        Cancel
      </button>
    </dialog>
  );
}

function valid(value: Content) {
  const body = value.snippet_language ? value.body : value.body.trim();
  return (
    body.trim().length > 0 &&
    [...body].length <= 4000 &&
    new TextEncoder().encode(body).byteLength <= 8192
  );
}
function ContentInput({
  value,
  change,
  title,
  disabled,
}: {
  value: Content;
  change: (next: Content) => void;
  title: string;
  disabled: boolean;
}) {
  return (
    <>
      <label className="chat-input-label">
        {title}
        <textarea
          value={value.body}
          rows={3}
          disabled={disabled}
          onChange={(event) =>
            change({ ...value, body: event.currentTarget.value })
          }
        />
      </label>
      <SelectField
        label="Message format"
        value={value.snippet_language ?? ""}
        disabled={disabled}
        onChange={(event) => {
          const next = language.safeParse(event.currentTarget.value);
          change({ ...value, snippet_language: next.data ?? null });
        }}
      >
        <option value="">Message text</option>
        {language.options.map((item) => (
          <option key={item} value={item}>
            {item === "text" ? "Plain code" : item}
          </option>
        ))}
      </SelectField>
    </>
  );
}
const blank: Content = { body: "", snippet_language: null };
type Stream = ReturnType<typeof useConversation>;
function Composer({ stream, enabled }: { stream: Stream; enabled: boolean }) {
  const [content, setContent] = useState<Content>(blank);
  const [issue, setIssue] = useState("");
  const [retry, setRetry] = useState<
    (Content & { client_message_id: string }) | null
  >(null);
  const action = useSubmission();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!enabled || action.pending) return;
    if (!retry && !valid(content)) {
      setIssue("Enter a nonblank message up to 4,000 characters and 8 KiB.");
      return;
    }
    setIssue("");
    const input = retry ?? {
      ...content,
      client_message_id: crypto.randomUUID(),
    };
    void action.run(async () => {
      try {
        await stream.send(input);
        setRetry(null);
        setContent(blank);
      } catch (error) {
        if (
          !(error instanceof ApiError) ||
          [
            unknownOutcome,
            "SERVICE_UNAVAILABLE",
            "HTTP_ERROR",
            "INTERNAL_ERROR",
            "RESPONSE_INVALID",
          ].includes(error.code)
        )
          setRetry(input);
        throw error;
      }
    });
  }
  return (
    <form
      className="chat-composer"
      onSubmit={submit}
      onKeyDown={(event) => {
        if (
          (event.ctrlKey || event.metaKey) &&
          event.key === "Enter" &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault();
          event.currentTarget.requestSubmit();
        }
      }}
    >
      <ContentInput
        value={content}
        change={setContent}
        title="Message"
        disabled={!enabled || action.pending || Boolean(retry)}
      />
      <div className="chat-actions">
        <button type="submit" disabled={!enabled || action.pending}>
          {retry ? "Retry message" : "Send"}
        </button>
        {action.pending && <span role="status">Sending…</span>}
        {retry && (
          <span role="status">
            Delivery is uncertain. Retrying uses the original message ID.
          </span>
        )}
      </div>
      {(issue || action.error) && (
        <Notice error>{issue || action.error}</Notice>
      )}
    </form>
  );
}

function MessageAction({
  item,
  mode,
  stream,
  close,
}: {
  item: Message;
  mode: "edit" | "delete";
  stream: Stream;
  close: () => void;
}) {
  const [content, setContent] = useState<Content>({
    body: item.body ?? "",
    snippet_language: item.snippet_language,
  });
  const [uncertain, setUncertain] = useState(false);
  const action = useSubmission();
  const current = stream.state.messages.find(
    (message) => message.id === item.id,
  );
  const changed = Boolean(current && current.version !== item.version);
  const [observed, setObserved] = useState(false);
  const label = mode === "edit" ? "Edit message" : "Delete message";
  return (
    <ChatDialog title={label} close={close}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (
            changed ||
            (uncertain && !observed) ||
            action.pending ||
            (mode === "edit" && !valid(content))
          )
            return;
          void action.run(async (signal) => {
            try {
              await stream.mutate(item, mode === "edit" ? content : null);
              if (!signal.aborted) close();
            } catch (error) {
              if (
                error instanceof ApiError &&
                [
                  unknownOutcome,
                  "SERVICE_UNAVAILABLE",
                  "HTTP_ERROR",
                  "INTERNAL_ERROR",
                  "RESPONSE_INVALID",
                  "MESSAGE_VERSION_CONFLICT",
                ].includes(error.code)
              ) {
                setUncertain(true);
                setObserved(false);
              }
              throw error;
            }
          });
        }}
      >
        {mode === "edit" ? (
          <ContentInput
            value={content}
            change={setContent}
            title="Edited message"
            disabled={action.pending || changed}
          />
        ) : (
          <p>The conversation will retain a deleted-message marker.</p>
        )}
        {action.error && <Notice error>{action.error}</Notice>}
        {changed && (
          <Notice>
            This message changed. Close this dialog and open its latest version.
          </Notice>
        )}
        {uncertain && !changed && (
          <button
            type="button"
            className="secondary"
            onClick={() => {
              void stream.check()?.then(setObserved);
            }}
          >
            Check current message
          </button>
        )}
        <button
          type="submit"
          disabled={
            action.pending ||
            changed ||
            (uncertain && !observed) ||
            (mode === "edit" && !valid(content))
          }
        >
          {mode === "edit" ? "Save edit" : "Confirm deletion"}
        </button>
      </form>
    </ChatDialog>
  );
}

const readOnly: Record<string, string> = {
  channel_archived: "This channel is archived.",
  project_archived: "This project is archived.",
  peer_unavailable:
    "This direct message is read-only while the other participant is unavailable.",
};
export function ChatWindow({
  id,
  workspace,
  user,
  onRevoked,
}: {
  id: string;
  workspace: string;
  user: string;
  onRevoked: () => void;
}) {
  const stream = useConversation(id);
  const { state } = stream;
  const pane = useRef<HTMLDivElement>(null);
  const nearEnd = useRef(true);
  const anchor = useRef<number | undefined>(undefined);
  const opener = useRef<HTMLElement | null>(null);
  const [jump, setJump] = useState(false);
  const [dialog, setDialog] = useState<{
    item: Message;
    mode: "edit" | "delete";
  }>();
  const [archive, setArchive] = useState(false);
  const archiveAction = useSubmission();
  const members = useCallback(
    (signal: AbortSignal) =>
      workspaceApi.members(workspace, undefined, undefined, signal),
    [workspace],
  );
  const { resource } = useResource(members);
  const names = new Map(
    resource.state === "ready"
      ? resource.data.items.map((item) => [item.user_id, item.display_name])
      : [],
  );
  const { channel } = state;
  useEffect(() => {
    if (state.revoked) onRevoked();
  }, [state.revoked, onRevoked]);
  useLayoutEffect(() => {
    const view = pane.current;
    if (!view) return;
    if (anchor.current !== undefined) {
      view.scrollTop = view.scrollHeight - anchor.current;
      anchor.current = undefined;
    } else if (nearEnd.current) view.scrollTop = view.scrollHeight;
  }, [state.messages]);
  function close() {
    setDialog(undefined);
    setArchive(false);
    requestAnimationFrame(() => opener.current?.focus());
  }
  if (state.revoked)
    return (
      <section className="chat-conversation">
        <Notice error>{state.error}</Notice>
        <Link to={chatPath(workspace)}>Back to conversations</Link>
      </section>
    );
  if (!channel)
    return (
      <section className="chat-conversation" aria-busy={state.loading}>
        {state.error ? (
          <>
            <Notice error>{state.error}</Notice>
            <button type="button" onClick={stream.refresh}>
              Retry conversation
            </button>
          </>
        ) : (
          <p role="status">Loading conversation…</p>
        )}
      </section>
    );
  if (channel.workspace_id !== workspace)
    return <Notice error>This conversation is unavailable.</Notice>;
  const enabled = !state.loading && channel.actions.can_send;
  return (
    <section className="chat-conversation" aria-label="Conversation">
      <header className="chat-conversation-header">
        <Link className="chat-back" to={chatPath(workspace)}>
          Back to conversations
        </Link>
        <div>
          <h2>{channelLabel(channel)}</h2>
          <p
            className="chat-connection"
            data-connection={state.connection}
            role="status"
          >
            {state.connection === "live"
              ? "Live"
              : state.connection === "connecting"
                ? "Connecting…"
                : "Disconnected · REST available"}
            {channel.write_state !== "active" ? " · Read-only" : ""}
          </p>
        </div>
        {channel.actions.can_archive && !state.loading && (
          <button
            type="button"
            className="secondary"
            onClick={(event) => {
              opener.current = event.currentTarget;
              setArchive(true);
            }}
          >
            Archive channel
          </button>
        )}
      </header>
      {channel.write_state !== "active" && (
        <p className="chat-read-only">{readOnly[channel.write_state]}</p>
      )}
      {state.error && (
        <div className="chat-actions">
          <Notice error>{state.error}</Notice>
          <button type="button" onClick={stream.refresh}>
            Refresh
          </button>
        </div>
      )}
      <div
        className="chat-history"
        role="region"
        aria-label="Message history"
        tabIndex={0}
        ref={pane}
        onScroll={(event) => {
          const element = event.currentTarget;
          nearEnd.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            80;
          setJump(!nearEnd.current);
        }}
      >
        {state.loading ? (
          <p role="status">Checking conversation access…</p>
        ) : (
          <>
            {state.older && (
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  const view = pane.current;
                  if (view) anchor.current = view.scrollHeight - view.scrollTop;
                  void stream.older();
                }}
              >
                Load older messages
              </button>
            )}
            {!state.messages.length && <p>No messages yet.</p>}
            <ol>
              {state.messages.map((item) => (
                <li
                  className="chat-message"
                  key={item.id}
                  data-own={item.author_id === user}
                >
                  <div className="chat-message-meta">
                    <strong>
                      {item.author_id === user
                        ? "You"
                        : (names.get(item.author_id) ??
                          channel.peer?.display_name ??
                          "Workspace member")}
                    </strong>
                    <time dateTime={item.created_at}>
                      {dateLabel(item.created_at)}
                    </time>
                    {item.edited_at && !item.deleted_at && <span>Edited</span>}
                  </div>
                  {item.deleted_at ? (
                    <p className="chat-tombstone">Message deleted</p>
                  ) : item.snippet_language ? (
                    <>
                      <span className="chat-language">
                        {item.snippet_language}
                      </span>
                      <pre tabIndex={0} aria-label="Code snippet">
                        <code>{item.body}</code>
                      </pre>
                    </>
                  ) : (
                    <p className="chat-text">{item.body}</p>
                  )}
                  {enabled && item.author_id === user && !item.deleted_at && (
                    <div className="chat-actions">
                      {(["edit", "delete"] as const).map((mode) => (
                        <button
                          key={mode}
                          type="button"
                          className="secondary"
                          aria-label={
                            (mode === "edit" ? "Edit" : "Delete") + " message"
                          }
                          onClick={(event) => {
                            opener.current = event.currentTarget;
                            setDialog({ item, mode });
                          }}
                        >
                          {mode === "edit" ? "Edit" : "Delete"}
                        </button>
                      ))}
                    </div>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </div>
      {jump && (
        <button
          type="button"
          className="secondary chat-jump"
          onClick={() => {
            if (pane.current) {
              pane.current.scrollTop = pane.current.scrollHeight;
              nearEnd.current = true;
              setJump(false);
            }
          }}
        >
          Jump to latest
        </button>
      )}
      <Composer stream={stream} enabled={enabled} />
      {dialog && <MessageAction {...dialog} stream={stream} close={close} />}
      {archive && (
        <ChatDialog title="Archive channel" close={close}>
          <p>
            Authorized members can still read the history. Sending, editing, and
            deleting messages will be disabled.
          </p>
          {archiveAction.error && <Notice error>{archiveAction.error}</Notice>}
          <button
            type="button"
            disabled={archiveAction.pending}
            onClick={() =>
              void archiveAction.run(async (signal) => {
                await chatApi.archive(id, signal);
                stream.refresh();
                close();
              })
            }
          >
            Confirm archive
          </button>
        </ChatDialog>
      )}
    </section>
  );
}
