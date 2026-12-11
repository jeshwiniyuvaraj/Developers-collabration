import { useCallback, useRef, useState } from "react";
import {
  Link,
  useNavigate,
  useParams,
  useSearchParams,
} from "react-router-dom";
import { z } from "zod";
import { useSession } from "../../app/session";
import { Notice, useSubmission } from "../../components/common/form";
import { useResource } from "../../components/common/use-resource";
import { projectsApi } from "../projects/projects-api";
import { PagedItems, SelectField } from "../workspaces/workspace-controls";
import { WorkspaceSwitcher } from "../workspaces/workspace-switcher";
import { workspaceApi } from "../workspaces/workspaces-api";
import { ChatDialog, ChatWindow } from "./chat-window";
import { channelLabel, chatApi, chatPath } from "./channels-api";
import type { Conversation } from "./channels-api";
import "./channels.css";

function ChooseProject({
  workspace,
  value,
  onChange,
}: {
  workspace: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      projectsApi.list(workspace, { archive_state: "active" }, cursor, signal),
    [workspace],
  );
  return (
    <PagedItems
      load={load}
      empty="No active projects are available."
      render={(items) => (
        <SelectField
          label="Project"
          value={items.some((item) => item.id === value) ? value : ""}
          onChange={(event) => onChange(event.currentTarget.value)}
        >
          <option value="">Select a project</option>
          {items.map((item) => (
            <option key={item.id} value={item.id}>
              {item.name}
            </option>
          ))}
        </SelectField>
      )}
    />
  );
}

function CanCreateProject({
  project,
  children,
}: {
  project: string;
  children: React.ReactNode;
}) {
  const load = useCallback(
    (signal: AbortSignal) => projectsApi.detail(project, signal),
    [project],
  );
  const { resource } = useResource(load);
  if (resource.state === "loading")
    return <p role="status">Checking project permissions…</p>;
  if (resource.state === "error")
    return <Notice error>{resource.error}</Notice>;
  if (!resource.data.actions.edit) return <p>Choose a project you manage.</p>;
  return children;
}

function Creation({
  workspace,
  user,
  mode,
  close,
  onSave,
}: {
  workspace: string;
  user: string;
  mode: "channel" | "dm";
  close: () => void;
  onSave: (channel: Conversation) => void;
}) {
  const action = useSubmission();
  const load = useCallback(
    (signal: AbortSignal) => workspaceApi.details(workspace, signal),
    [workspace],
  );
  const { resource } = useResource(load);
  const [type, setType] = useState<"workspace" | "project">("project");
  const [project, setProject] = useState("");
  const [name, setName] = useState("");
  const [peer, setPeer] = useState("");
  const directory = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      workspaceApi.members(workspace, undefined, cursor, signal),
    [workspace],
  );
  const manager =
    resource.state === "ready" &&
    ["admin", "owner"].includes(resource.data.role);
  const title = mode === "dm" ? "Open direct message" : "Create channel";
  return (
    <ChatDialog title={title} close={close}>
      {action.error && <Notice error>{action.error}</Notice>}
      {mode === "dm" ? (
        <>
          <p>
            Opening a previous conversation restores your access to its retained
            messages.
          </p>
          <PagedItems
            load={directory}
            empty="No workspace members are available."
            render={(items) => (
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  if (
                    items.some(
                      (item) => item.user_id === peer && item.user_id !== user,
                    )
                  )
                    void action.run(async (signal) =>
                      onSave(await chatApi.open(workspace, peer, signal)),
                    );
                }}
              >
                <SelectField
                  label="Workspace member"
                  value={
                    items.some((item) => item.user_id === peer) ? peer : ""
                  }
                  required
                  onChange={(event) => setPeer(event.currentTarget.value)}
                >
                  <option value="">Select a member</option>
                  {items
                    .filter((item) => item.user_id !== user)
                    .map((item) => (
                      <option key={item.user_id} value={item.user_id}>
                        {item.display_name}
                      </option>
                    ))}
                </SelectField>
                <button type="submit" disabled={action.pending || !peer}>
                  Open conversation
                </button>
              </form>
            )}
          />
        </>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (
              (type === "workspace" && !manager) ||
              (type === "project" && !project)
            )
              return;
            void action.run(async (signal) =>
              onSave(
                await chatApi.create(
                  workspace,
                  name,
                  type === "project" ? project : undefined,
                  signal,
                ),
              ),
            );
          }}
        >
          <SelectField
            label="Channel type"
            value={type}
            onChange={(event) =>
              setType(
                event.currentTarget.value === "workspace"
                  ? "workspace"
                  : "project",
              )
            }
          >
            <option value="project">Project channel</option>
            {manager && <option value="workspace">Workspace channel</option>}
          </SelectField>
          {type === "project" && (
            <ChooseProject
              workspace={workspace}
              value={project}
              onChange={setProject}
            />
          )}
          <label className="chat-input-label">
            Channel name
            <input
              required
              minLength={2}
              maxLength={160}
              value={name}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </label>
          {type === "workspace" && manager && (
            <button type="submit" disabled={action.pending}>
              Create workspace channel
            </button>
          )}
          {type === "project" && project && (
            <CanCreateProject key={project} project={project}>
              <button type="submit" disabled={action.pending}>
                Create project channel
              </button>
            </CanCreateProject>
          )}
        </form>
      )}
    </ChatDialog>
  );
}

const groupLabels = {
  workspace: "Workspace channels",
  project: "Project channels",
  dm: "Direct messages",
} as const;
function Catalog({
  workspace,
  id,
  user,
}: {
  workspace: string;
  id?: string | undefined;
  user: string;
}) {
  const [mode, setMode] = useState<"channel" | "dm">();
  const opener = useRef<HTMLButtonElement | null>(null);
  const navigate = useNavigate();
  const load = useCallback(
    (cursor: string | undefined, signal: AbortSignal) =>
      chatApi.list(workspace, cursor, signal),
    [workspace],
  );
  const close = () => {
    setMode(undefined);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <aside className="chat-sidebar" aria-label="Conversations">
      <div className="chat-actions">
        <button
          type="button"
          className="secondary"
          onClick={(event) => {
            opener.current = event.currentTarget;
            setMode("channel");
          }}
        >
          New channel
        </button>
        <button
          type="button"
          className="secondary"
          onClick={(event) => {
            opener.current = event.currentTarget;
            setMode("dm");
          }}
        >
          New direct message
        </button>
      </div>
      <PagedItems
        load={load}
        empty="No conversations in this workspace."
        render={(items) =>
          Object.entries(groupLabels).map(([type, label]) => {
            const group = items.filter((item) => item.type === type);
            return group.length ? (
              <section key={type} className="chat-group">
                <h2>{label}</h2>
                <ul>
                  {group.map((item) => (
                    <li key={item.id}>
                      <Link
                        aria-current={id === item.id ? "page" : undefined}
                        to={chatPath(workspace, item.id)}
                      >
                        {channelLabel(item)}
                        {item.write_state !== "active" && (
                          <small>Read-only</small>
                        )}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null;
          })
        }
      />
      {mode && (
        <Creation
          workspace={workspace}
          user={user}
          mode={mode}
          close={close}
          onSave={(item) => {
            close();
            void navigate(chatPath(item.workspace_id, item.id));
          }}
        />
      )}
    </aside>
  );
}

function ConversationScreen({
  id,
  candidate,
  user,
}: {
  id: string;
  candidate?: string | undefined;
  user: string;
}) {
  const load = useCallback(
    (signal: AbortSignal) => chatApi.detail(id, signal),
    [id],
  );
  const { resource, retry } = useResource(load);
  const [revoked, setRevoked] = useState(false);
  const onRevoked = useCallback(() => setRevoked(true), []);
  if (revoked)
    return (
      <>
        <Notice error>This conversation is unavailable.</Notice>
        <Link to="/channels">Back to conversations</Link>
      </>
    );
  if (resource.state === "loading")
    return <p role="status">Opening conversation…</p>;
  if (resource.state === "error")
    return (
      <>
        <Notice error>{resource.error}</Notice>
        <button type="button" onClick={retry}>
          Retry conversation
        </button>
      </>
    );
  const workspace = resource.data.workspace_id;
  if (candidate && candidate !== workspace)
    return <Notice error>This conversation is unavailable.</Notice>;
  return (
    <div className="chat-layout" data-conversation="true">
      <Catalog workspace={workspace} id={id} user={user} />
      <ChatWindow
        key={id}
        id={id}
        workspace={workspace}
        user={user}
        onRevoked={onRevoked}
      />
    </div>
  );
}

export function ChannelsPage() {
  const [params] = useSearchParams();
  const route = useParams();
  const { status } = useSession();
  const workspace = z.uuid().safeParse(params.get("workspace_id")).data;
  const id = z.uuid().safeParse(route.id).data;
  if (status.kind !== "user") return null;
  const user = status.user.id;
  return (
    <div className="chat-page">
      <header className="chat-page-header">
        <h1>Conversations</h1>
        <WorkspaceSwitcher
          key={workspace}
          selected={workspace}
          destination={chatPath}
        />
      </header>
      {route.id ? (
        id ? (
          <ConversationScreen
            key={user + ":" + id + ":" + (workspace ?? "")}
            id={id}
            candidate={workspace}
            user={user}
          />
        ) : (
          <Notice error>This conversation is unavailable.</Notice>
        )
      ) : workspace ? (
        <div className="chat-layout">
          <Catalog
            workspace={workspace}
            key={user + ":" + workspace}
            user={user}
          />
          <div className="chat-empty">
            <p>Select a conversation to see its history.</p>
          </div>
        </div>
      ) : (
        <p>Select a workspace to see its conversations.</p>
      )}
    </div>
  );
}
