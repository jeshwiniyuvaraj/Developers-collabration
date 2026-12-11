import { randomUUID } from "node:crypto";
import type {
  IncomingMessage,
  Server as HttpServer,
  ServerResponse,
} from "node:http";
import { Server } from "socket.io";
import type { Socket } from "socket.io";
import {
  HttpError,
  csrfRejected,
  invalid,
  unauthenticated,
  unavailable,
} from "../middleware/errors.ts";
import { ChatLimit } from "../middleware/rate.ts";
import type { RateLimits } from "../middleware/rate.ts";
import { parse } from "../middleware/request.ts";
import type { Audit } from "../middleware/request.ts";
import { equalsSecret, isOpaque } from "../modules/auth/auth.crypto.ts";
import type { SessionHttp } from "../modules/auth/session.http.ts";
import {
  socketDelete,
  socketEdit,
  socketJoin,
  socketLeave,
  socketSend,
} from "../modules/channels/channels.schema.ts";
import type {
  Channels,
  ChatActor,
  ChatSignal,
} from "../modules/channels/channels.service.ts";

type Ack = (value: unknown) => void;
type Subscription = {
  id: string;
  channel: string;
  workspace: string;
  room: string;
};
type Peer = {
  socket: Socket;
  actor: ChatActor;
  subscription: Subscription | undefined;
  busy: boolean;
  deadline: number;
  expiry: NodeJS.Timeout | undefined;
};
const needsJoin = () =>
  new HttpError(
    409,
    "CHAT_SUBSCRIPTION_REQUIRED",
    "Open the conversation again.",
  );
function failure(error: unknown) {
  const safe = error instanceof HttpError ? error : unavailable();
  return {
    success: false as const,
    error: { code: safe.code, message: safe.message },
    ...(error instanceof ChatLimit
      ? { retry_after_seconds: error.seconds }
      : {}),
  };
}

export function allowChatTransport(req: IncomingMessage, origin: string) {
  const supplied = req.headers.origin;
  const upgrade =
    req.headers.upgrade !== undefined ||
    new URLSearchParams(req.url?.split("?")[1]).get("transport") ===
      "websocket";
  const site = req.headers["sec-fetch-site"];
  if (supplied !== undefined)
    return (
      supplied === origin &&
      (site === undefined || site === "same-origin" || site === "none")
    );
  return !upgrade && req.method === "GET" && site === "same-origin";
}

export class ChatSockets {
  private readonly channels: Channels;
  private readonly sessions: SessionHttp;
  private readonly limits: RateLimits;
  private readonly origin: string;
  private readonly audit: Audit;
  private io: Server | undefined;
  private timer: NodeJS.Timeout | undefined;
  private running = false;
  private draining = false;
  private readonly peers = new Map<string, Peer>();
  private readonly pending = new WeakMap<Socket, Peer>();
  private readonly signals = new Map<string, ChatSignal>();
  private readonly changedWorkspaces = new Set<string>();

  constructor(
    channels: Channels,
    sessions: SessionHttp,
    limits: RateLimits,
    origin: string,
    audit: Audit,
  ) {
    this.channels = channels;
    this.sessions = sessions;
    this.limits = limits;
    this.origin = origin;
    this.audit = audit;
    channels.connectSignals(
      (signal) => this.schedule(signal),
      (workspace) => this.accessChanged(workspace),
    );
  }

  attach(server: HttpServer) {
    if (this.io) return;
    const io = new Server(server, {
      path: "/socket.io",
      serveClient: false,
      maxHttpBufferSize: 12 * 1024,
      perMessageDeflate: false,
      allowRequest: (request, accept) => {
        try {
          this.limits.chat(
            "connect",
            request.socket.remoteAddress ?? "unknown",
          );
          accept(
            null,
            !this.draining && allowChatTransport(request, this.origin),
          );
        } catch {
          accept("Connection unavailable", false);
        }
      },
    });
    this.io = io;
    io.engine.use(
      (
        req: IncomingMessage,
        _res: ServerResponse,
        next: (error?: Error) => void,
      ) => {
        if (this.draining || !allowChatTransport(req, this.origin))
          next(new Error("Connection unavailable"));
        else next();
      },
    );
    io.use((socket, next) => {
      void this.authenticate(socket)
        .then((peer) => {
          this.pending.set(socket, peer);
          next();
        })
        .catch((error: unknown) => {
          const value = failure(error);
          const problem = Object.assign(new Error(value.error.message), {
            data: {
              code: value.error.code,
              retry_after_seconds: value.retry_after_seconds,
            },
          });
          next(problem);
        });
    });
    io.on("connection", (socket) => {
      const peer = this.pending.get(socket);
      this.pending.delete(socket);
      if (!peer || this.draining || this.full(peer.actor.principal.userId)) {
        socket.disconnect(true);
        return;
      }
      this.peers.set(socket.id, peer);
      this.expire(peer, peer.deadline);
      socket.onAny((event: string, ...args: unknown[]) => {
        void this.command(peer, event, args).catch(() =>
          this.audit("chat_command_failed"),
        );
      });
      socket.once("disconnect", () => {
        clearTimeout(peer.expiry);
        this.peers.delete(socket.id);
      });
    });
    this.timer = setInterval(() => this.pulse(), 15000);
    this.timer.unref();
  }

  private async authenticate(socket: Socket): Promise<Peer> {
    const auth: unknown = socket.handshake.auth;
    if (
      typeof auth !== "object" ||
      auth === null ||
      Object.keys(auth).length !== 1 ||
      !("csrf_token" in auth) ||
      !isOpaque(auth.csrf_token)
    )
      throw csrfRejected();
    const session = await this.sessions.fromCookie(
      socket.handshake.headers.cookie,
    );
    if (!session?.principal?.verified) throw unauthenticated();
    if (!equalsSecret(session.csrf, auth.csrf_token)) throw csrfRejected();
    if (this.full(session.principal.userId)) throw new ChatLimit(15);
    const peer: Peer = {
      socket,
      actor: { sessionId: session.id, principal: session.principal },
      busy: false,
      subscription: undefined,
      expiry: undefined,
      deadline: Math.min(
        session.expires.getTime(),
        Date.parse(session.principal.state.absolute_expires_at),
      ),
    };
    return peer;
  }
  private full(user: string) {
    return (
      this.peers.size >= 500 ||
      [...this.peers.values()].filter(
        (peer) => peer.actor.principal.userId === user,
      ).length >= 8
    );
  }
  private expire(peer: Peer, deadline: number) {
    clearTimeout(peer.expiry);
    peer.expiry = setTimeout(
      () => {
        void this.revalidate(peer, false);
      },
      Math.max(1, deadline - Date.now() + 25),
    );
    peer.expiry.unref();
  }
  private leave(peer: Peer) {
    const joined = peer.subscription;
    peer.subscription = undefined;
    if (joined) void peer.socket.leave(joined.room);
  }
  private rejectPeer(peer: Peer, error: unknown, expected?: Subscription) {
    if (
      error instanceof HttpError &&
      error.code === "AUTHENTICATION_REQUIRED"
    ) {
      peer.socket.emit("chat:session_ended", {
        code: "AUTHENTICATION_REQUIRED",
      });
      peer.socket.disconnect(true);
    } else if (error instanceof HttpError && error.status === 404) {
      const sub = peer.subscription;
      if (expected && sub !== expected) return;
      if (sub)
        peer.socket.emit("chat:access_changed", {
          channel_id: sub.channel,
          subscription_id: sub.id,
          state: "revoked",
        });
      this.leave(peer);
    } else {
      peer.socket.disconnect(true);
    }
  }
  private async revalidate(peer: Peer, refresh: boolean) {
    if (!peer.socket.connected) return;
    const sub = peer.subscription;
    try {
      const session = await this.channels.verify(peer.actor);
      this.expire(
        peer,
        Math.min(
          session.expires.getTime(),
          Date.parse(peer.actor.principal.state.absolute_expires_at),
        ),
      );
      if (sub)
        await this.channels.gate(peer.actor, sub.channel, () => {
          if (refresh && peer.socket.connected && peer.subscription === sub)
            peer.socket.emit("chat:access_changed", {
              channel_id: sub.channel,
              subscription_id: sub.id,
              state: "refresh",
            });
        });
    } catch (error) {
      this.rejectPeer(peer, error, sub);
    }
  }
  private async command(peer: Peer, event: string, args: unknown[]) {
    const callback = args[1];
    let replied = false;
    const ack: Ack | undefined =
      args.length === 2 && typeof callback === "function"
        ? (output) => {
            if (replied) return;
            replied = true;
            (callback as Ack)(output);
          }
        : undefined;
    try {
      this.limits.chat("command", peer.actor.principal.userId);
    } catch (error) {
      ack?.(failure(error));
      return;
    }
    if (!ack) return;
    if (peer.busy) {
      ack(
        failure(unavailable("Finish the current chat command and try again.")),
      );
      return;
    }
    peer.busy = true;
    try {
      await this.channels.verify(peer.actor);
      const value = args[0];
      if (event === "chat:join") {
        const { channel_id } = parse(socketJoin, value);
        await this.channels.gate(peer.actor, channel_id, (channel) => {
          if (!peer.socket.connected) return;
          if (peer.subscription?.channel !== channel.id) {
            this.leave(peer);
            const room = "chat:" + channel.workspace_id + ":" + channel.id;
            peer.subscription = {
              id: randomUUID(),
              channel: channel.id,
              workspace: channel.workspace_id,
              room,
            };
            void peer.socket.join(room);
          }
          ack({
            success: true,
            data: { channel, subscription_id: peer.subscription.id },
          });
        });
        return;
      }
      if (event === "chat:leave") {
        const { subscription_id } = parse(socketLeave, value);
        if (peer.subscription?.id === subscription_id) this.leave(peer);
        ack({ success: true, data: { subscription_id } });
        return;
      }
      const action =
        event === "chat:send"
          ? { kind: "send" as const, input: parse(socketSend, value) }
          : event === "chat:edit"
            ? { kind: "edit" as const, input: parse(socketEdit, value) }
            : event === "chat:delete"
              ? { kind: "delete" as const, input: parse(socketDelete, value) }
              : undefined;
      if (!action) throw invalid();
      const sub = peer.subscription;
      if (!sub || sub.id !== action.input.subscription_id) throw needsJoin();
      const budgeted = {
        ...peer.actor,
        budget: (workspace: string) =>
          this.limits.chat(
            "message",
            workspace + ":" + peer.actor.principal.userId,
          ),
      };
      const data =
        action.kind === "send"
          ? await this.channels.send(budgeted, sub.channel, action.input)
          : {
              message: await this.channels.mutate(
                budgeted,
                action.input.message_id,
                action.kind === "edit" ? action.input : action.input.version,
                sub.channel,
              ),
            };
      await this.channels.gate(peer.actor, sub.channel, () => {
        if (!peer.socket.connected || peer.subscription !== sub)
          throw needsJoin();
        ack({ success: true, data });
      });
    } catch (error) {
      const safe = failure(error);
      ack(safe);
      if (safe.error.code === "AUTHENTICATION_REQUIRED")
        this.rejectPeer(peer, error);
    } finally {
      peer.busy = false;
    }
  }
  private schedule(signal: ChatSignal) {
    if (!this.io || this.draining) return;
    const previous = this.signals.get(signal.channel_id);
    if (!previous && this.signals.size >= 500) return;
    if (
      !previous?.change_seq ||
      (signal.change_seq &&
        BigInt(signal.change_seq) > BigInt(previous.change_seq))
    )
      this.signals.set(signal.channel_id, signal);
    if (!signal.change_seq)
      this.changedWorkspaces.add("channel:" + signal.channel_id);
    this.plan();
  }
  private accessChanged(workspace: string) {
    if (!this.io || this.draining || this.changedWorkspaces.size >= 500) return;
    this.changedWorkspaces.add(workspace);
    this.plan();
  }
  sessionsChanged(scope: { sessionId?: string; userId?: string }) {
    if (scope.sessionId) this.accessChanged("session:" + scope.sessionId);
    if (scope.userId) this.accessChanged("user:" + scope.userId);
  }
  private pulse() {
    if (this.draining) return;
    this.changedWorkspaces.add("*");
    this.plan();
  }
  private plan() {
    if (this.running || this.draining) return;
    this.running = true;
    setImmediate(() => {
      void this.flush()
        .catch(() => this.audit("chat_publication_failed"))
        .finally(() => {
          this.running = false;
          if (this.signals.size || this.changedWorkspaces.size) this.plan();
        });
    });
  }
  private async flush() {
    const signals = new Map(this.signals);
    const changed = new Set(this.changedWorkspaces);
    this.signals.clear();
    this.changedWorkspaces.clear();
    const peers = [...this.peers.values()];
    for (let index = 0; index < peers.length; index += 4) {
      await Promise.all(
        peers.slice(index, index + 4).map(async (peer) => {
          const sub = peer.subscription;
          const signal = sub ? signals.get(sub.channel) : undefined;
          if (
            changed.has("*") ||
            changed.has("session:" + peer.actor.sessionId) ||
            changed.has("user:" + peer.actor.principal.userId) ||
            (sub &&
              (changed.has(sub.workspace) ||
                changed.has("channel:" + sub.channel)))
          )
            await this.revalidate(
              peer,
              Boolean(
                sub &&
                (changed.has(sub.workspace) ||
                  changed.has("channel:" + sub.channel)),
              ),
            );
          if (
            !signal?.change_seq ||
            !sub ||
            !peer.socket.connected ||
            peer.subscription !== sub
          )
            return;
          try {
            await this.channels.gate(peer.actor, sub.channel, () => {
              if (peer.socket.connected && peer.subscription === sub)
                peer.socket.emit("chat:changed", {
                  channel_id: sub.channel,
                  subscription_id: sub.id,
                  change_seq: signal.change_seq,
                });
            });
          } catch (error) {
            this.rejectPeer(peer, error, sub);
          }
        }),
      );
    }
  }
  shutdown() {
    this.draining = true;
    clearInterval(this.timer);
    this.signals.clear();
    this.changedWorkspaces.clear();
    for (const peer of this.peers.values()) {
      clearTimeout(peer.expiry);
      peer.socket.disconnect(true);
    }
    this.peers.clear();
    this.io?.engine.close();
  }
}
