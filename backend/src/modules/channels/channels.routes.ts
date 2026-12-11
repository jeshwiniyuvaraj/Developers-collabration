import { Router } from "express";
import type { Request, RequestHandler, Response } from "express";
import { unauthenticated } from "../../middleware/errors.ts";
import type { RateLimits } from "../../middleware/rate.ts";
import { parse, success } from "../../middleware/request.ts";
import { bodyless, noRequestBody, route } from "../../middleware/route.ts";
import { strictJson } from "../../middleware/strict-json.ts";
import type { SessionHttp } from "../auth/session.http.ts";
import { uuid } from "../workspaces/workspaces.schema.ts";
import {
  catalogQuery,
  changesQuery,
  createChannel,
  deleteQuery,
  editMessage,
  openDm,
  pagination,
  sendMessage,
} from "./channels.schema.ts";
import type { Channels } from "./channels.service.ts";

export function channelRoutes(
  channels: Channels,
  session: SessionHttp,
  limits: RateLimits,
) {
  const router = Router({ strict: true, caseSensitive: true });
  function actor(
    request: Request,
    response: Response,
    mode: "read" | "message" | "manage",
  ) {
    const sessionValue = session.session(request);
    const principal = sessionValue.principal;
    if (!principal?.verified) throw unauthenticated();
    return {
      sessionId: sessionValue.id,
      principal,
      budget: (workspace: string) => {
        limits.chat(mode, workspace + ":" + principal.userId, response);
      },
    };
  }
  function read(path: string, handler: RequestHandler, query = false) {
    router.get(
      path,
      route(path),
      limits.network("READS"),
      session.load,
      session.requireVerified,
      ...(query ? [noRequestBody] : bodyless),
      handler,
    );
  }
  function write(
    method: "post" | "patch" | "delete",
    path: string,
    handler: RequestHandler,
    body: "json" | "empty" | "query",
  ) {
    router[method](
      path,
      route(path),
      limits.network("WRITES"),
      session.load,
      session.requireVerified,
      session.checkCsrf,
      ...(body === "json"
        ? strictJson
        : body === "empty"
          ? bodyless
          : [noRequestBody]),
      handler,
    );
  }
  const id = (request: Request) => parse(uuid, request.params.id);
  read(
    "/channels",
    async (request, response) => {
      success(
        response,
        await channels.list(
          actor(request, response, "read"),
          parse(catalogQuery, request.query),
        ),
      );
    },
    true,
  );
  write(
    "post",
    "/channels",
    async (request, response) => {
      const record = await channels.create(
        actor(request, response, "manage"),
        parse(createChannel, request.body),
      );
      success(
        response.status(201).location("/api/v1/channels/" + record.id),
        record,
      );
    },
    "json",
  );
  write(
    "post",
    "/channels/direct-messages",
    async (request, response) => {
      const { workspace_id, recipient_id } = parse(openDm, request.body);
      const { channel, created } = await channels.open(
        actor(request, response, "manage"),
        workspace_id,
        recipient_id,
      );
      if (created)
        response.status(201).location("/api/v1/channels/" + channel.id);
      success(response, channel);
    },
    "json",
  );
  read("/channels/:id", async (request, response) => {
    success(
      response,
      await channels.detail(actor(request, response, "read"), id(request)),
    );
  });
  write(
    "post",
    "/channels/:id/archive",
    async (request, response) => {
      success(
        response,
        await channels.archive(actor(request, response, "manage"), id(request)),
      );
    },
    "empty",
  );
  read(
    "/channels/:id/messages",
    async (request, response) => {
      success(
        response,
        await channels.history(
          actor(request, response, "read"),
          id(request),
          parse(pagination, request.query),
        ),
      );
    },
    true,
  );
  read(
    "/channels/:id/messages/changes",
    async (request, response) => {
      success(
        response,
        await channels.changes(
          actor(request, response, "read"),
          id(request),
          parse(changesQuery, request.query),
        ),
      );
    },
    true,
  );
  write(
    "post",
    "/channels/:id/messages",
    async (request, response) => {
      const { message, created } = await channels.send(
        actor(request, response, "message"),
        id(request),
        parse(sendMessage, request.body),
      );
      success(response.status(created ? 201 : 200), message);
    },
    "json",
  );
  write(
    "patch",
    "/messages/:id",
    async (request, response) => {
      success(
        response,
        await channels.mutate(
          actor(request, response, "message"),
          id(request),
          parse(editMessage, request.body),
        ),
      );
    },
    "json",
  );
  write(
    "delete",
    "/messages/:id",
    async (request, response) => {
      await channels.mutate(
        actor(request, response, "message"),
        id(request),
        parse(deleteQuery, request.query).version,
      );
      response.status(204).end();
    },
    "query",
  );
  return router;
}
