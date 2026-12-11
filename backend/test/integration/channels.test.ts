import { randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Server } from "node:http";
import { io } from "socket.io-client";
import type { Socket } from "socket.io-client";
import supertest from "supertest";
import type { Response, Test } from "supertest";
import { afterAll, beforeAll, expect, test } from "vitest";
import { PasswordWork } from "../../src/modules/auth/auth.crypto.ts";
import { fixture } from "./support.ts";

const workspace = randomUUID(),
  project = randomUUID(),
  otherWorkspace = randomUUID(),
  ownerId = randomUUID(),
  peerId = randomUUID(),
  strangerId = randomUUID();
const password = "Synthetic chat fixture password";
const root = "/api/v1";
type Actor = { cookie: string; csrf: string };
let system: Awaited<ReturnType<typeof fixture>>,
  server: Server,
  http: ReturnType<typeof supertest>,
  origin: string;
let owner: Actor, peer: Actor, stranger: Actor;
let shared: string, dm: string, projectChannel: string;
const sockets = new Set<Socket>();
function socketEvent(socket: Socket, event: string): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const receive = (...values: unknown[]) => {
      clearTimeout(timer);
      resolve(values);
    };
    const timer = setTimeout(() => {
      socket.off(event, receive);
      reject(new Error("Timed out waiting for " + event));
    }, 5000);
    socket.once(event, receive);
  });
}
const conversation = (id: string) => root + "/channels/" + id;
function entry(response: Response): Actor {
  const value: unknown = response.headers["set-cookie"],
    csrf: unknown = response.headers["x-csrf-token"];
  if (
    !Array.isArray(value) ||
    typeof value[0] !== "string" ||
    typeof csrf !== "string"
  )
    throw new Error("Fixture session missing");
  return { cookie: value[0].split(";")[0] ?? "", csrf };
}
function auth(request: Test, actor: Actor) {
  return request
    .set("Cookie", actor.cookie)
    .set("X-CSRF-Token", actor.csrf)
    .set("Origin", system.origin);
}
async function login(email: string) {
  const initial = entry(await http.get(root + "/auth/me").expect(401));
  return entry(
    await auth(http.post(root + "/auth/login"), initial)
      .send({ email, password })
      .expect(200),
  );
}
function socket(
  actor: Actor,
  headers: Record<string, string> = {},
  csrf = actor.csrf,
) {
  const client = io(origin, {
    transports: ["websocket"],
    autoConnect: false,
    reconnection: false,
    auth: { csrf_token: csrf },
    extraHeaders: { Cookie: actor.cookie, Origin: system.origin, ...headers },
  });
  sockets.add(client);
  return client;
}
async function connect(actor: Actor) {
  const client = socket(actor);
  const event = socketEvent(client, "connect");
  client.connect();
  await event;
  return client;
}
async function request(
  socket: Socket,
  event: string,
  input: object,
): Promise<unknown> {
  const value: unknown = await socket.timeout(3000).emitWithAck(event, input);
  return value;
}

beforeAll(async () => {
  system = await fixture();
  server = system.app.listen(0, "127.0.0.1");
  system.attachChat(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Chat fixture did not start");
  origin = "http://127.0.0.1:" + address.port;
  http = supertest(server);
  const db = system.db.admin;
  const hash = await new PasswordWork(1).hash(password);
  await db.query(
    `INSERT INTO codesync.users(id,email,password_hash,verified_at) VALUES
    ($1,'chat-owner@fixture.test',$4,now()),($2,'chat-peer@fixture.test',$4,now()),($3,'chat-stranger@fixture.test',$4,now())`,
    [ownerId, peerId, strangerId, hash],
  );
  await db.query(
    "INSERT INTO codesync.profiles(user_id,display_name) VALUES ($1,'Chat Owner'),($2,'Chat Peer'),($3,'Chat Stranger')",
    [ownerId, peerId, strangerId],
  );
  await db.query(
    "INSERT INTO codesync.workspaces(id,name,name_key,slug,created_by) VALUES ($1,'Chat Fixture','chat fixture','chat-fixture',$3),($2,'Foreign Scope','foreign scope','foreign-scope',$4)",
    [workspace, otherWorkspace, ownerId, strangerId],
  );
  await db.query(
    "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'owner'),($1,$3,'member'),($4,$5,'owner')",
    [workspace, ownerId, peerId, otherWorkspace, strangerId],
  );
  await db.query(
    "INSERT INTO codesync.projects(id,workspace_id,name,name_key) VALUES ($1,$2,'Chat Project','chat project')",
    [project, workspace],
  );
  await db.query(
    "INSERT INTO codesync.project_members(workspace_id,project_id,user_id,role) VALUES ($1,$2,$3,'lead')",
    [workspace, project, ownerId],
  );
  owner = await login("chat-owner@fixture.test");
  peer = await login("chat-peer@fixture.test");
  stranger = await login("chat-stranger@fixture.test");
}, 15000);
afterAll(async () => {
  for (const client of sockets) client.disconnect();
  if (system) system.stopChat();
  if (server?.listening)
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  await system?.close();
});

test("named channels inherit only approved scope and require CSRF and management authority", async () => {
  const body = { workspace_id: workspace, type: "workspace", name: "General" };
  await auth(http.post(root + "/channels"), peer)
    .send(body)
    .expect(403);
  await http
    .post(root + "/channels")
    .set("Cookie", owner.cookie)
    .send(body)
    .expect(403);
  const created = await auth(http.post(root + "/channels"), owner)
    .send(body)
    .expect(201);
  shared = String(created.body.data.id);
  expect(created.headers.location).toBe(conversation(shared));
  await auth(http.post(root + "/channels"), owner)
    .send({ ...body, name: "GENERAL" })
    .expect(409);
  const response = await auth(http.post(root + "/channels"), owner)
    .send({
      workspace_id: workspace,
      type: "project",
      project_id: project,
      name: "Private",
    })
    .expect(201);
  projectChannel = String(response.body.data.id);
  await auth(http.get(conversation(projectChannel)), peer).expect(404);
  await auth(http.get(conversation(shared)), stranger).expect(404);
  await auth(http.get(root + "/channels?workspace_id=" + workspace), peer)
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data.items).toMatchObject([
        { id: shared, actions: { can_send: true, can_archive: false } },
      ]);
    });
});

test("reversed DM opens create only one conversation and conceal it from outside the pair", async () => {
  const results = await Promise.all([
    auth(http.post(root + "/channels/direct-messages"), owner).send({
      workspace_id: workspace,
      recipient_id: peerId,
    }),
    auth(http.post(root + "/channels/direct-messages"), peer).send({
      workspace_id: workspace,
      recipient_id: ownerId,
    }),
  ]);
  expect(results.map((reply) => reply.status).sort()).toEqual([200, 201]);
  dm = String(results[0]?.body.data.id);
  expect(String(results[1]?.body.data.id)).toBe(dm);
  expect(
    (
      await system.db.admin.query(
        "SELECT 1 FROM codesync.channel_members WHERE channel_id=$1",
        [dm],
      )
    ).rowCount,
  ).toBe(2);
  await auth(http.post(root + "/channels/direct-messages"), owner)
    .send({ workspace_id: workspace, recipient_id: strangerId })
    .expect(404);
  await auth(http.get(conversation(dm) + "/messages"), stranger).expect(404);
});

test("Socket.IO verifies Origin and CSRF, delivers only committed hints, and shares durable replay across transports", async () => {
  for (const client of [
    socket(owner, { Origin: "https://foreign.example.test" }),
    socket(owner, {}, "invalid"),
  ]) {
    const error = socketEvent(client, "connect_error");
    client.connect();
    await error;
    client.disconnect();
  }
  const sender = await connect(owner),
    recipient = await connect(peer);
  try {
    const read = (client: Socket) =>
      request(client, "chat:join", { channel_id: shared });
    const [a, b] = await Promise.all([read(sender), read(recipient)]);
    expect(a).toMatchObject({
      success: true,
      data: { channel: { id: shared } },
    });
    if (
      typeof a !== "object" ||
      !a ||
      !("data" in a) ||
      typeof a.data !== "object" ||
      !a.data ||
      !("subscription_id" in a.data)
    )
      throw new Error("Join reply invalid");
    expect(b).toMatchObject({
      success: true,
      data: { channel: { id: shared } },
    });
    expect(
      await request(recipient, "chat:join", { channel_id: projectChannel }),
    ).toMatchObject({
      success: false,
      error: { code: "CHAT_RESOURCE_NOT_FOUND" },
    });
    const subscription_id = String(a.data.subscription_id);
    const client_message_id = randomUUID();
    const hint = socketEvent(recipient, "chat:changed");
    const send = {
      client_message_id,
      body: "  <script>literal</script>\n",
      snippet_language: "typescript",
    };
    const results = await Promise.all([
      request(sender, "chat:send", { subscription_id, ...send }),
      ...Array.from({ length: 19 }, () =>
        auth(http.post(conversation(shared) + "/messages"), owner)
          .send(send)
          .then((reply) => reply.status),
      ),
    ]);
    expect(results[0]).toMatchObject({
      success: true,
      data: { message: { body: send.body } },
    });
    const [notice] = await hint;
    expect(notice).toMatchObject({ channel_id: shared, change_seq: "1" });
    expect(notice).not.toHaveProperty("body");
    expect(
      (
        await system.db.admin.query(
          "SELECT 1 FROM codesync.messages WHERE channel_id=$1 AND client_message_id=$2",
          [shared, client_message_id],
        )
      ).rowCount,
    ).toBe(1);
    await auth(http.get(conversation(shared) + "/messages"), peer)
      .expect(200)
      .expect((reply) => {
        expect(reply.body.data.items).toMatchObject([
          { created_seq: "1", client_message_id: null, body: send.body },
        ]);
      });
    sender.emit("chat:send", {
      subscription_id,
      client_message_id: randomUUID(),
      body: "No acknowledgement",
    });
    expect(await request(sender, "chat:invalid", {})).toMatchObject({
      success: false,
      error: { code: "VALIDATION_ERROR" },
    });
    expect(
      (
        await system.db.admin.query(
          "SELECT 1 FROM codesync.messages WHERE channel_id=$1",
          [shared],
        )
      ).rowCount,
    ).toBe(1);
    const ended = socketEvent(sender, "chat:session_ended");
    await auth(http.post(root + "/auth/logout"), owner).expect(200);
    await ended;
    owner = await login("chat-owner@fixture.test");
  } finally {
    sender.disconnect();
    recipient.disconnect();
  }
}, 15000);

test("versions, history and bounded recovery converge on edits and deletion tombstones", async () => {
  const history = await auth(
    http.get(conversation(shared) + "/messages"),
    owner,
  ).expect(200);
  const id = String(history.body.data.items[0].id),
    cursor = String(history.body.data.sync_cursor);
  await auth(http.patch(root + "/messages/" + id), peer)
    .send({ version: 1, body: "Forbidden", snippet_language: null })
    .expect(403);
  const edits = await Promise.all([
    auth(http.patch(root + "/messages/" + id), owner).send({
      version: 1,
      body: "Changed A",
      snippet_language: null,
    }),
    auth(http.patch(root + "/messages/" + id), owner).send({
      version: 1,
      body: "Changed B",
      snippet_language: null,
    }),
  ]);
  expect(edits.map((reply) => reply.status).sort()).toEqual([200, 409]);
  await auth(
    http.delete(root + "/messages/" + id + "?version=1"),
    owner,
  ).expect(409);
  await auth(
    http.delete(root + "/messages/" + id + "?version=2"),
    owner,
  ).expect(204);
  await auth(
    http.delete(root + "/messages/" + id + "?version=2"),
    owner,
  ).expect(204);
  await auth(
    http.get(
      conversation(shared) +
        "/messages/changes?cursor=" +
        encodeURIComponent(cursor),
    ),
    owner,
  )
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data.items).toMatchObject([
        {
          id,
          body: null,
          snippet_language: null,
          created_seq: "1",
          change_seq: "3",
          version: 3,
        },
      ]);
    });
  await auth(
    http.get(
      conversation(shared) +
        "/messages/changes?cursor=" +
        encodeURIComponent(cursor),
    ),
    peer,
  ).expect(400);
  await auth(http.post(conversation(shared) + "/archive"), owner).expect(200);
  await auth(http.post(conversation(shared) + "/messages"), owner)
    .send({ body: "Blocked", client_message_id: randomUUID() })
    .expect(409);
  await auth(http.get(conversation(shared) + "/messages"), peer).expect(200);
});

test("history stays stable across windows on a populated channel and serves thirty concurrent reads", async () => {
  const ids = Array.from({ length: 75 }, () => randomUUID());
  const clientIds = ids.map(() => randomUUID());
  const db = system.db.admin;
  await db.query(
    `INSERT INTO codesync.messages(id,channel_id,author_id,client_message_id,body,created_seq,change_seq)
    SELECT source.id,$1,$2,source.client_id,'Page fixture '||source.seq,source.seq,source.seq
    FROM unnest($3::uuid[],$4::uuid[]) WITH ORDINALITY AS source(id,client_id,seq)`,
    [projectChannel, ownerId, ids, clientIds],
  );
  await db.query(
    "UPDATE codesync.channels SET last_change_seq=75 WHERE id=$1",
    [projectChannel],
  );
  const path = conversation(projectChannel) + "/messages";
  const first = await auth(http.get(path + "?limit=25"), owner).expect(200);
  const high = String(first.body.data.sync_cursor);
  expect(
    first.body.data.items.map(
      (item: { created_seq: string }) => item.created_seq,
    ),
  ).toEqual(Array.from({ length: 25 }, (_, index) => String(75 - index)));
  const sent = await auth(http.post(path), owner)
    .send({ client_message_id: randomUUID(), body: "Interleaved send" })
    .expect(201);
  const lastId = String(sent.body.data.id);
  await auth(http.patch(root + "/messages/" + ids[49]), owner)
    .send({ version: 1, body: "Interleaved edit", snippet_language: null })
    .expect(200);
  await auth(
    http.get(
      path +
        "?cursor=" +
        encodeURIComponent(String(first.body.data.next_cursor)),
    ),
    owner,
  )
    .expect(200)
    .expect((reply) => {
      expect(
        reply.body.data.items.map(
          (item: { created_seq: string }) => item.created_seq,
        ),
      ).toEqual(Array.from({ length: 25 }, (_, index) => String(50 - index)));
      expect(reply.body.data.items[0]).toMatchObject({
        body: "Interleaved edit",
        version: 2,
      });
    });
  const changes = path + "/changes?limit=1&cursor=";
  const delta = await auth(
    http.get(changes + encodeURIComponent(high)),
    owner,
  ).expect(200);
  expect(delta.body.data.items).toMatchObject([
    { created_seq: "76", change_seq: "76" },
  ]);
  await auth(
    http.delete(root + "/messages/" + lastId + "?version=1"),
    owner,
  ).expect(204);
  const terminal = await auth(
    http.get(changes + encodeURIComponent(String(delta.body.data.next_cursor))),
    owner,
  ).expect(200);
  expect(terminal.body.data.items).toMatchObject([
    { created_seq: "50", change_seq: "77" },
  ]);
  await auth(
    http.get(
      changes + encodeURIComponent(String(terminal.body.data.sync_cursor)),
    ),
    owner,
  )
    .expect(200)
    .expect((reply) => {
      expect(reply.body.data.items).toMatchObject([
        { created_seq: "76", change_seq: "78", body: null },
      ]);
    });
  const times = await Promise.all(
    Array.from({ length: 30 }, async () => {
      const started = performance.now();
      await auth(http.get(path + "?limit=25"), owner).expect(200);
      return performance.now() - started;
    }),
  );
  times.sort((a, b) => a - b);
  console.log(
    JSON.stringify({
      history_parallel_clients: times.length,
      p95_ms: Math.round(times[28] ?? 0),
    }),
  );
  expect(times[28]).toBeLessThan(500);
});

test("workspace exit revokes socket access and DM reopening restores the caller's grant", async () => {
  const client = await connect(peer);
  try {
    expect(
      await request(client, "chat:join", { channel_id: dm }),
    ).toMatchObject({ success: true });
    const revoked = socketEvent(client, "chat:access_changed");
    await auth(
      http.delete(root + "/workspaces/" + workspace + "/members/" + peerId),
      owner,
    ).expect(204);
    const [notice] = await revoked;
    expect(notice).toMatchObject({ channel_id: dm, state: "revoked" });
    await auth(http.get(conversation(dm)), peer).expect(404);
    await auth(http.get(conversation(dm)), owner)
      .expect(200)
      .expect((reply) =>
        expect(reply.body.data.write_state).toBe("peer_unavailable"),
      );
    await system.db.admin.query(
      "INSERT INTO codesync.workspace_members(workspace_id,user_id,role) VALUES ($1,$2,'member')",
      [workspace, peerId],
    );
    await auth(http.post(root + "/channels/direct-messages"), owner)
      .send({ workspace_id: workspace, recipient_id: peerId })
      .expect(200);
    await auth(http.get(conversation(dm)), peer).expect(404);
    await auth(http.post(root + "/channels/direct-messages"), peer)
      .send({ workspace_id: workspace, recipient_id: ownerId })
      .expect(200)
      .expect((reply) =>
        expect(reply.body.data).toMatchObject({
          id: dm,
          write_state: "active",
        }),
      );
  } finally {
    client.disconnect();
  }
}, 10000);
