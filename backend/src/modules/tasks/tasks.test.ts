import { expect, test } from "vitest";
import {
  allocate,
  authorizePatch,
  checkTransition,
  insertionIndex,
} from "./tasks.policy.ts";
import { statuses, taskCreate, taskList, taskPatch } from "./tasks.schema.ts";
import type { Status } from "./tasks.schema.ts";

test("workflow has only approved ordinary transitions", () => {
  const allowed: Record<Status, Status[]> = {
    backlog: ["backlog", "todo"],
    todo: ["todo", "backlog", "in_progress", "done"],
    in_progress: ["in_progress", "todo", "done"],
    done: ["done", "in_progress"],
  };
  for (const from of statuses)
    for (const to of statuses) {
      if (allowed[from].includes(to))
        expect(() => checkTransition(from, to)).not.toThrow();
      else
        expect(() => checkTransition(from, to)).toThrow(
          expect.objectContaining({ code: "TASK_STATUS_CONFLICT" }),
        );
    }
});

test("rank allocation is exact at the maximum and honors the batch order", () => {
  expect(allocate([], 0, 1)).toEqual({ positions: [1024n], repack: false });
  const order = [
    { id: "a", position: "1" },
    { id: "b", position: "2" },
  ];
  const result = allocate(order, 1, 2);
  const stride = 9007199254740992n / 5n;
  expect(result).toEqual({
    positions: [stride, 2n * stride, 3n * stride, 4n * stride],
    repack: true,
  });
  expect(
    allocate([{ id: "a", position: "9007199254740987" }], 1, 1).positions,
  ).toEqual([9007199254740989n]);
  expect(
    insertionIndex(order, { kind: "between", before_id: "a", after_id: "b" }),
  ).toBe(1);
  expect(() =>
    insertionIndex(order, { kind: "between", before_id: "b", after_id: "a" }),
  ).toThrow(expect.objectContaining({ code: "TASK_ORDER_CONFLICT" }));
});

test("schemas normalize code points and nulls and member permissions reject submitted restricted fields", () => {
  const workspace_id = "b0bd0839-1c4b-4422-8430-bd0b8f69f289",
    project_id = "d377ccfe-ac22-46e3-b063-eb2b25835a47";
  const data = taskCreate.parse({
    workspace_id,
    project_id,
    title: "  e\u0301🐙 ",
    description: " a\r\n\tb ",
  });
  expect(data).toMatchObject({
    title: "é🐙",
    description: "a\n\tb",
    status: "backlog",
  });
  expect(
    taskList.safeParse({ workspace_id, project_id, view: "board" }).success,
  ).toBe(false);
  expect(taskPatch.safeParse({ version: 1 }).success).toBe(false);
  expect(
    taskPatch.parse({ version: 1, description: " " }).description,
  ).toBeNull();
  expect(() =>
    authorizePatch(false, true, { version: 1, sprint_id: null }),
  ).toThrow(expect.objectContaining({ code: "PROJECT_ACTION_DENIED" }));
  expect(() =>
    authorizePatch(false, true, { version: 1, status: "done" }),
  ).not.toThrow();
});
