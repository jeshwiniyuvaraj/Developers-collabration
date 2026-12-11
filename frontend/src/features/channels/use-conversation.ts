import { useEffect, useRef, useState } from "react";
import { io } from "socket.io-client";
import type { Socket } from "socket.io-client";
import { z } from "zod";
import {
  ApiError,
  errorMessage,
  isAbort,
  socketCsrf,
} from "../../services/api";
import { channel, chatApi, message } from "./channels-api";
import type { Content, Conversation, Message } from "./channels-api";

const join = z.object({ channel, subscription_id: z.uuid() });
const changed = z.object({
  channel_id: z.uuid(),
  subscription_id: z.uuid(),
  change_seq: z.string().regex(/^(?:0|[1-9][0-9]{0,18})$/),
});
const notice = z.object({
  channel_id: z.uuid(),
  subscription_id: z.uuid(),
  state: z.enum(["revoked", "refresh"]),
});
const errorAck = z.object({
  success: z.literal(false),
  error: z.object({ code: z.string(), message: z.string() }),
  retry_after_seconds: z.number().optional(),
});
const maxMessages = 500;
export const unknownOutcome = "CHAT_OUTCOME_UNCERTAIN";
const missing = (error: unknown) =>
  error instanceof ApiError &&
  [
    "CHAT_RESOURCE_NOT_FOUND",
    "WORKSPACE_RESOURCE_NOT_FOUND",
    "AUTHENTICATION_REQUIRED",
  ].includes(error.code);

function merge(current: Message[], updated: Message[], older: boolean) {
  const rows = new Map(current.map((item) => [item.id, item]));
  const first = current[0];
  for (const item of updated) {
    const old = rows.get(item.id);
    if (
      !old &&
      !older &&
      first &&
      BigInt(item.created_seq) < BigInt(first.created_seq)
    )
      continue;
    if (!old || old.version <= item.version) rows.set(item.id, item);
  }
  return [...rows.values()]
    .sort((a, b) =>
      BigInt(a.created_seq) < BigInt(b.created_seq)
        ? -1
        : a.id === b.id
          ? 0
          : 1,
    )
    .slice(-maxMessages);
}

async function command<T>(
  socket: Socket,
  event: string,
  payload: object,
  schema: z.ZodType<T>,
) {
  let response: unknown;
  try {
    if (!socket.connected) throw new Error("Socket disconnected");
    response = await socket.timeout(5000).emitWithAck(event, payload);
  } catch {
    throw new ApiError(
      unknownOutcome,
      "The server may have received this command. Check the conversation before retrying.",
    );
  }
  const fail = errorAck.safeParse(response);
  if (fail.success)
    throw new ApiError(
      fail.data.error.code,
      fail.data.error.message,
      fail.data.retry_after_seconds
        ? Date.now() + fail.data.retry_after_seconds * 1000
        : undefined,
    );
  const result = z
    .object({ success: z.literal(true), data: schema })
    .safeParse(response);
  if (!result.success)
    throw new ApiError(
      unknownOutcome,
      "The server returned an unexpected acknowledgement.",
    );
  return result.data.data;
}

type ConversationState = {
  channel: Conversation | undefined;
  messages: Message[];
  older: boolean;
  loading: boolean;
  error: string;
  connection: "connecting" | "live" | "disconnected" | "unauthorized";
  revoked: boolean;
};
const empty: ConversationState = {
  channel: undefined,
  messages: [],
  older: false,
  loading: true,
  error: "",
  connection: "connecting",
  revoked: false,
};
type Controls = {
  signal: AbortSignal;
  socket: Socket;
  subscription: string | undefined;
  sync: () => void;
  check: () => Promise<boolean>;
  older: () => Promise<void>;
  denied: (error: unknown) => void;
};

export function useConversation(id: string) {
  const [state, setState] = useState<ConversationState>(empty);
  const controls = useRef<Controls | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let checkpoint: string | undefined, olderCursor: string | undefined;
    let rows: Message[] = [];
    let cycle: Promise<boolean> | undefined;
    let more = false,
      loadingOlder = false,
      revoked = false,
      scopeVerified = false,
      detailNeeded = false,
      authorizationGeneration = 0;
    const recentChanges = new Map<string, Message>();
    let retryTime = 0,
      failures = 0,
      backoff: number | undefined;
    let highest = 0n,
      merged = 0n;
    const publish = (values: Partial<ConversationState>) => {
      if (!signal.aborted) setState((previous) => ({ ...previous, ...values }));
    };
    const socket = io({
      autoConnect: false,
      forceNew: true,
      reconnectionDelay: 600,
      reconnectionDelayMax: 5000,
      timeout: 5000,
      auth: (callback: (data: object) => void) => {
        void socketCsrf(signal)
          .then((token) => callback({ csrf_token: token }))
          .catch((error) => {
            if (!signal.aborted && missing(error)) deny(error);
            callback({});
          });
      },
    });
    const active: Controls = {
      signal,
      socket,
      subscription: undefined,
      sync: () => {
        void schedule();
      },
      check: async () => {
        if (cycle) await cycle;
        return schedule();
      },
      older: () => loadOlder(),
      denied: (error) => deny(error),
    };
    controls.current = active;
    function deny(error: unknown) {
      if (!missing(error) || signal.aborted) return;
      revoked = true;
      rows = [];
      recentChanges.clear();
      checkpoint = undefined;
      olderCursor = undefined;
      active.subscription = undefined;
      socket.disconnect();
      publish({
        ...empty,
        connection: "unauthorized",
        loading: false,
        revoked: true,
        error: "This conversation is unavailable.",
      });
    }
    function failed(error: unknown) {
      if (signal.aborted || isAbort(error)) return;
      if (missing(error)) {
        deny(error);
        return;
      }
      failures++;
      retryTime = Math.max(
        error instanceof ApiError ? (error.retryAt ?? 0) : 0,
        Date.now() +
          Math.min(30000, 500 * 2 ** Math.min(failures, 6)) +
          Math.random() * 200,
      );
      publish({ error: errorMessage(error), loading: !scopeVerified });
      window.clearTimeout(backoff);
      backoff = window.setTimeout(schedule, retryTime - Date.now());
    }
    async function initialize() {
      const generation = authorizationGeneration;
      const [detail, history] = await Promise.all([
        chatApi.detail(id, signal),
        chatApi.history(id, undefined, signal),
      ]);
      if (revoked || signal.aborted) return;
      rows = merge([], history.items, true);
      recentChanges.clear();
      olderCursor = history.next_cursor ?? undefined;
      checkpoint = history.sync_cursor ?? undefined;
      merged = rows.reduce(
        (latest, item) =>
          BigInt(item.change_seq) > latest ? BigInt(item.change_seq) : latest,
        0n,
      );
      scopeVerified = generation === authorizationGeneration;
      if (scopeVerified) detailNeeded = false;
      else more = true;
      publish({
        channel: detail,
        messages: rows,
        older: Boolean(olderCursor),
        loading: !scopeVerified,
        error: "",
      });
      if (merged < highest) more = true;
    }
    async function readChanges() {
      const generation = authorizationGeneration;
      let cursor = checkpoint;
      if (!cursor) {
        await initialize();
        return;
      }
      if (detailNeeded) {
        const detail = await chatApi.detail(id, signal);
        if (authorizationGeneration === generation) detailNeeded = false;
        publish({ channel: detail });
      }
      // A completed window is the only checkpoint used after a network interruption.
      for (let pages = 0; pages < 20; pages++) {
        const page = await chatApi.changes(id, cursor, signal);
        if (revoked || signal.aborted) return;
        for (const item of page.items) {
          const earlier = recentChanges.get(item.id);
          if (!earlier || earlier.version < item.version)
            recentChanges.set(item.id, item);
        }
        if (recentChanges.size > 1000) {
          checkpoint = undefined;
          await initialize();
          return;
        }
        rows = merge(rows, page.items, false);
        merged = page.items.reduce(
          (latest, item) =>
            BigInt(item.change_seq) > latest ? BigInt(item.change_seq) : latest,
          merged,
        );
        scopeVerified = generation === authorizationGeneration;
        if (!scopeVerified) more = true;
        setState((current) => ({
          ...current,
          loading: !scopeVerified,
          error: "",
          messages: rows,
          older: Boolean(olderCursor) && rows.length < maxMessages,
          channel: current.channel
            ? {
                ...current.channel,
                write_state: page.write_state,
                actions: page.actions,
              }
            : undefined,
        }));
        if (page.sync_cursor) {
          checkpoint = page.sync_cursor;
          return;
        }
        if (!page.next_cursor) break;
        cursor = page.next_cursor;
        if (rows.length >= maxMessages) {
          checkpoint = undefined;
          await initialize();
          return;
        }
      }
      checkpoint = undefined;
      await initialize();
    }
    function schedule(): Promise<boolean> {
      if (signal.aborted || revoked || Date.now() < retryTime)
        return Promise.resolve(false);
      if (cycle) {
        more = true;
        return cycle;
      }
      more = false;
      cycle = readChanges()
        .then(() => {
          failures = 0;
          retryTime = 0;
          return scopeVerified;
        })
        .catch((error: unknown) => {
          if (
            checkpoint &&
            error instanceof ApiError &&
            error.code === "VALIDATION_ERROR"
          ) {
            checkpoint = undefined;
            more = true;
          } else failed(error);
          return false;
        })
        .finally(() => {
          cycle = undefined;
          if (more) void schedule();
        });
      return cycle;
    }
    async function loadOlder() {
      if (loadingOlder || !olderCursor || revoked || rows.length >= maxMessages)
        return;
      loadingOlder = true;
      try {
        const cursor = olderCursor;
        const page = await chatApi.history(id, cursor, signal);
        if (olderCursor !== cursor || signal.aborted) return;
        rows = merge(
          rows,
          page.items.map((item) => {
            const newer = recentChanges.get(item.id);
            return newer && newer.version > item.version ? newer : item;
          }),
          true,
        );
        olderCursor = page.next_cursor ?? undefined;
        publish({
          messages: rows,
          older: Boolean(olderCursor) && rows.length < maxMessages,
        });
      } catch (error) {
        failed(error);
      } finally {
        loadingOlder = false;
      }
    }

    socket.on("connect", () => {
      void command(socket, "chat:join", { channel_id: id }, join)
        .then((data) => {
          if (signal.aborted || !socket.connected) return;
          active.subscription = data.subscription_id;
          publish({ channel: data.channel, connection: "live" });
          retryTime = 0;
          schedule();
        })
        .catch((error: unknown) => {
          failed(error);
          publish({ connection: "disconnected" });
        });
    });
    socket.on("connect_error", (error: Error) => {
      const details = z
        .object({ data: z.object({ code: z.string() }).optional() })
        .safeParse(error);
      if (
        details.success &&
        details.data.data?.code === "AUTHENTICATION_REQUIRED"
      ) {
        deny(new ApiError("AUTHENTICATION_REQUIRED", "Sign in to continue."));
        return;
      }
      publish({ connection: "disconnected" });
    });
    socket.on("disconnect", () => {
      active.subscription = undefined;
      if (revoked || signal.aborted) return;
      scopeVerified = false;
      detailNeeded = true;
      authorizationGeneration++;
      publish({ connection: "disconnected", loading: true });
      retryTime = 0;
      schedule();
      // A server disconnect needs explicit reconnection. Transport loss uses Socket.IO backoff.
      if (!socket.active)
        window.setTimeout(() => {
          if (!signal.aborted && !revoked) socket.connect();
        }, 1000);
    });
    socket.on("chat:changed", (value: unknown) => {
      const hint = changed.safeParse(value);
      if (
        !hint.success ||
        hint.data.channel_id !== id ||
        hint.data.subscription_id !== active.subscription
      )
        return;
      highest =
        BigInt(hint.data.change_seq) > highest
          ? BigInt(hint.data.change_seq)
          : highest;
      schedule();
    });
    socket.on("chat:access_changed", (value: unknown) => {
      const event = notice.safeParse(value);
      if (
        !event.success ||
        event.data.channel_id !== id ||
        event.data.subscription_id !== active.subscription
      )
        return;
      if (event.data.state === "revoked")
        deny(
          new ApiError(
            "CHAT_RESOURCE_NOT_FOUND",
            "This conversation is unavailable.",
          ),
        );
      else {
        scopeVerified = false;
        detailNeeded = true;
        authorizationGeneration++;
        publish({ loading: true });
        retryTime = 0;
        void schedule();
      }
    });
    socket.on("chat:session_ended", () =>
      deny(new ApiError("AUTHENTICATION_REQUIRED", "Sign in to continue.")),
    );
    function refreshVisible() {
      if (document.visibilityState === "visible") schedule();
    }
    const poll = window.setInterval(refreshVisible, 15000);
    window.addEventListener("focus", refreshVisible);
    schedule();
    socket.connect();
    return () => {
      controller.abort();
      socket.removeAllListeners();
      socket.disconnect();
      window.clearInterval(poll);
      window.clearTimeout(backoff);
      window.removeEventListener("focus", refreshVisible);
      if (controls.current === active) controls.current = null;
    };
  }, [id]);

  async function send(input: Content & { client_message_id: string }) {
    const active = controls.current;
    if (!active) throw new DOMException("Conversation closed", "AbortError");
    try {
      if (active.socket.connected && active.subscription)
        await command(
          active.socket,
          "chat:send",
          { ...input, subscription_id: active.subscription },
          z.object({ message, created: z.boolean() }),
        );
      else await chatApi.send(id, input, active.signal);
    } catch (error) {
      active.denied(error);
      throw error;
    } finally {
      active.sync();
    }
  }
  async function mutate(item: Message, content: Content | null) {
    const active = controls.current;
    if (!active) throw new DOMException("Conversation closed", "AbortError");
    try {
      if (active.socket.connected && active.subscription) {
        await command(
          active.socket,
          content ? "chat:edit" : "chat:delete",
          {
            subscription_id: active.subscription,
            message_id: item.id,
            version: item.version,
            ...content,
          },
          z.object({ message }),
        );
      } else if (content)
        await chatApi.edit(
          item.id,
          { ...content, version: item.version },
          active.signal,
        );
      else await chatApi.remove(item.id, item.version, active.signal);
    } catch (error) {
      active.denied(error);
      throw error;
    } finally {
      active.sync();
    }
  }
  return {
    state,
    send,
    mutate,
    refresh: () => controls.current?.sync(),
    check: () => controls.current?.check(),
    older: () => controls.current?.older(),
  };
}
