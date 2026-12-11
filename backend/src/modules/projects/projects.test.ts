import { describe, expect, test } from "vitest";
import {
  checkMilestoneStatus,
  checkProjectStatus,
  projectAccess,
} from "./projects.policy.ts";
import { list, milestoneCreate, update } from "./projects.schema.ts";

describe("project contracts", () => {
  test("grants are scoped and Owner/Admin inheritance does not need an assignment", () => {
    expect(projectAccess("owner", null)).toEqual({
      visible: true,
      manager: true,
      owner: true,
    });
    expect(projectAccess("admin", null)).toEqual({
      visible: true,
      manager: true,
      owner: false,
    });
    expect(projectAccess("member", "lead")).toEqual({
      visible: true,
      manager: true,
      owner: false,
    });
    expect(projectAccess("member", "member")).toEqual({
      visible: true,
      manager: false,
      owner: false,
    });
    expect(projectAccess("member", null)).toEqual({
      visible: false,
      manager: false,
      owner: false,
    });
  });
  test("explicit statuses support reopen and distinguish invalid transitions", () => {
    expect(() => checkProjectStatus("completed", "in_progress")).not.toThrow();
    expect(() => checkProjectStatus("planned", "completed")).toThrow(
      expect.objectContaining({ code: "PROJECT_STATUS_CONFLICT" }),
    );
    expect(() => checkProjectStatus("completed", "completed")).not.toThrow();
    expect(() => checkMilestoneStatus("planned", "completed")).not.toThrow();
    expect(() => checkMilestoneStatus("completed", "planned")).toThrow(
      expect.objectContaining({ code: "MILESTONE_STATUS_CONFLICT" }),
    );
  });
  test("dates, Unicode lengths, nullable values and strict patch allowlists", () => {
    const workspace_id = "12345678-1234-4234-8234-123456789012";
    expect(list.parse({ workspace_id, q: " e\u0301 " })).toMatchObject({
      q: "é",
      archive_state: "active",
    });
    expect(
      list.safeParse({
        workspace_id,
        deadline_from: "0002-01-01",
        deadline_to: "0001-01-01",
      }).success,
    ).toBe(false);
    expect(update.parse({ description: " \r\n ", deadline: null })).toEqual({
      description: null,
      deadline: null,
    });
    expect(update.safeParse({ workspace_id }).success).toBe(false);
    expect(update.safeParse({ name: "😀".repeat(100) }).success).toBe(true);
    expect(update.safeParse({ name: "😀".repeat(101) }).success).toBe(false);
    expect(
      milestoneCreate.safeParse({ title: "Leap", due_date: "1900-02-29" })
        .success,
    ).toBe(false);
    expect(
      milestoneCreate.safeParse({ title: "Leap", due_date: "2000-02-29" })
        .success,
    ).toBe(true);
  });
});
