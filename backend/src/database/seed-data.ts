import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { nameKey } from "../modules/workspaces/workspaces.schema.ts";

export const demoId = (n: number) =>
  `57000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const email = (alias: string) => `${alias}@demo.codesync.test`;
const profiles = [
  [
    "alex",
    "Alex Morgan",
    "Platform engineering lead. Owns the commuter information and service reliability roadmap.",
    [0, 1, 2],
  ],
  [
    "priya",
    "Priya Shah",
    "Delivery manager coordinating accessible passenger experiences and rollout reviews.",
    [3, 4],
  ],
  [
    "mateo",
    "Mateo Ruiz",
    "Backend lead for real-time rail feeds and data quality.",
    [0, 2, 5],
  ],
  [
    "linh",
    "Linh Tran",
    "Frontend developer building keyboard-accessible rider tools.",
    [1, 3, 6],
  ],
  [
    "noor",
    "Noor Haddad",
    "Accessibility tester preparing to join the next rider research cycle.",
    [3, 4],
  ],
  [
    "hana",
    "Hana Park",
    "Maintainer for a separate environmental monitoring workspace.",
    [2, 7],
  ],
  [
    "eli",
    "Eli Brooks",
    "Data quality engineer evaluating transit feed changes before joining.",
    [0, 7],
  ],
  ["sam", "Sam Okafor", "New developer awaiting email verification.", []],
] as const;
export const demoAccountCount = profiles.length;
const skills = [
  "TypeScript",
  "React",
  "PostgreSQL",
  "Accessibility",
  "Playwright",
  "Express",
  "CSS",
  "Data Quality",
];

type Cell = string | number | boolean | null | Buffer;
type Row = readonly Cell[];

export async function insertDemoData(
  client: PoolClient,
  hashes: readonly string[],
) {
  const inserted: Record<string, number> = {};
  // Table and column identifiers come exclusively from the literals below.
  async function add(
    table: string,
    columns: string,
    rows: readonly Row[],
    suffix = "",
  ) {
    const values = rows.flat();
    const tuples = rows.map(
      (row, index) =>
        `(${row.map((_, column) => `$${index * row.length + column + 1}`).join(", ")})`,
    );
    const result = await client.query(
      `INSERT INTO codesync.${table} (${columns}) VALUES ${tuples.join(", ")} ${suffix}`,
      values,
    );
    inserted[table] = result.rowCount ?? 0;
  }

  const now = Date.now();
  const day = 86_400_000;
  const at = (offset: number) => new Date(now + offset * day).toISOString();
  const date = (offset: number) => at(offset).slice(0, 10);
  const created = at(-10);
  const owner = demoId(1);
  const transit = demoId(100);
  const fieldLab = demoId(101);
  const empty = demoId(102);
  const rail = demoId(300);
  const accessibility = demoId(301);
  const landing = demoId(302);
  const archive = demoId(303);
  const sensors = demoId(304);

  await add(
    "users",
    "id, email, password_hash, verified_at, created_at, updated_at",
    profiles.map(([alias], index) => [
      demoId(index + 1),
      email(alias),
      hashes[index]!,
      alias === "sam" ? null : created,
      created,
      created,
    ]),
  );
  await add(
    "profiles",
    "user_id, display_name, bio",
    profiles.map(([, name, bio], i) => [demoId(i + 1), name, bio]),
  );
  await add(
    "skills",
    "id, name",
    skills.map((name, i) => [demoId(50 + i), name]),
    "ON CONFLICT (name) DO NOTHING",
  );
  const skillIds = await client.query<{ id: string; name: string }>(
    "SELECT id,name FROM codesync.skills WHERE name=ANY($1::text[])",
    [skills],
  );
  const byName = new Map(skillIds.rows.map(({ name, id }) => [name, id]));
  await add(
    "profile_skills",
    "user_id, skill_id",
    profiles.flatMap(([, , , assigned], i) =>
      assigned.map((index) => [demoId(i + 1), byName.get(skills[index]!)!]),
    ),
  );

  const workspaces = [
    [transit, "Harbor Transit Lab", "demo-harbor-transit", owner],
    [fieldLab, "Cedar Field Observatory", "demo-cedar-observatory", demoId(6)],
    [empty, "Harbor Research Sandbox", "demo-harbor-sandbox", owner],
  ] as const;
  await add(
    "workspaces",
    "id, name, name_key, slug, created_by, created_at, updated_at",
    workspaces.map(([id, name, slug, actor]) => [
      id,
      name,
      nameKey(name),
      slug,
      actor,
      created,
      created,
    ]),
  );
  const transitRoles = [
    "owner",
    "admin",
    "member",
    "member",
    "member",
  ] as const;
  await add(
    "workspace_members",
    "workspace_id, user_id, role, joined_at, updated_at",
    [
      ...transitRoles.map((role, i) => [
        transit,
        demoId(i + 1),
        role,
        at(-9),
        at(-9),
      ]),
      [fieldLab, demoId(6), "owner", at(-9), at(-9)],
      [empty, owner, "owner", at(-9), at(-9)],
    ],
  );

  const teams = [
    [
      demoId(200),
      transit,
      "Rail Data & Reliability",
      "Keeps the arrivals pipeline observable and resilient.",
    ],
    [
      demoId(201),
      transit,
      "Passenger Experience",
      "Designs and tests accessible rider-facing workflows.",
    ],
    [
      demoId(202),
      transit,
      "Accessibility Research",
      "An empty roster for the next usability study.",
    ],
    [
      demoId(203),
      fieldLab,
      "Sensor Operations",
      "Maintains field hardware and environmental ingestion.",
    ],
  ] as const;
  await add(
    "teams",
    "id, workspace_id, name, name_key, description, created_at, updated_at",
    teams.map(([id, scope, name, description]) => [
      id,
      scope,
      name,
      nameKey(name),
      description,
      at(-8),
      at(-8),
    ]),
  );
  const teamMembers = [
    [0, 1],
    [0, 3],
    [1, 2],
    [1, 4],
    [3, 6],
  ] as const;
  await add(
    "team_members",
    "workspace_id, team_id, user_id, assigned_at",
    teamMembers.map(([team, user]) => [
      teams[team][1],
      teams[team][0],
      demoId(user),
      at(-7),
    ]),
  );

  const invitations = [
    ["eli", "member", "pending", -0.5, 2, null],
    ["noor", "member", "accepted", -10, -7, -9],
    ["rowan", "member", "declined", -7, -4, -6],
    ["tess", "member", "expired", -6, -3, -3],
    ["yara", "admin", "revoked", -5, -2, -4],
  ] as const;
  await add(
    "invitations",
    "id, workspace_id, email, invited_by, role, token_hash, status, created_at, updated_at, issued_at, expires_at, resolved_at",
    invitations.map(
      ([alias, role, state, issued, expires, resolved], index) => [
        demoId(600 + index),
        transit,
        email(alias),
        owner,
        role,
        randomBytes(32),
        state,
        at(issued),
        at(resolved ?? issued),
        at(issued),
        at(expires),
        resolved === null ? null : at(resolved),
      ],
    ),
  );
  await add(
    "workspace_activity",
    "id, workspace_id, actor_id, type, target_id, occurred_at",
    [
      ...workspaces.map(([id, , , actor], i) => [
        demoId(620 + i),
        id,
        actor,
        "workspace_created",
        id,
        created,
      ]),
      ...teams.map(([id, scope], i) => [
        demoId(630 + i),
        scope,
        scope === fieldLab ? demoId(6) : owner,
        "team_created",
        id,
        at(-8),
      ]),
      ...teamMembers.map(([team, user], i) => [
        demoId(640 + i),
        teams[team][1],
        team === 3 ? demoId(6) : owner,
        "team_member_added",
        demoId(user),
        at(-7),
      ]),
      ...invitations.map(([, , , issued], i) => [
        demoId(650 + i),
        transit,
        owner,
        "invitation_issued",
        demoId(600 + i),
        at(issued),
      ]),
      [
        demoId(660),
        transit,
        demoId(5),
        "invitation_accepted",
        demoId(601),
        at(-9),
      ],
      [demoId(661), transit, owner, "invitation_revoked", demoId(604), at(-4)],
      [demoId(662), transit, demoId(2), "workspace_updated", transit, at(-2)],
    ],
  );

  const projects = [
    [
      rail,
      transit,
      "Rail Arrival API",
      "Ingest arrival predictions, reconcile cancellations, and publish reliable station estimates.",
      "in_progress",
      28,
      null,
      3,
    ],
    [
      accessibility,
      transit,
      "Station Accessibility Map",
      "Surface working lifts and step-free routes before passengers leave home.",
      "on_hold",
      54,
      null,
      4,
    ],
    [
      landing,
      transit,
      "Service Alerts Landing Page",
      "Prepare a public status page for major disruptions and planned engineering work.",
      "planned",
      null,
      null,
      2,
    ],
    [
      archive,
      transit,
      "Legacy Timetable Export",
      "Retained CSV export prototype used for the first conductor trial.",
      "completed",
      -4,
      -2,
      3,
    ],
    [
      sensors,
      fieldLab,
      "Creek Sensor Calibration",
      "Validate conductivity and temperature readings across bridge-side stations.",
      "in_progress",
      35,
      null,
      6,
    ],
  ] as const;
  await add(
    "projects",
    "id, workspace_id, name, name_key, description, status, deadline, archived_at, created_at, updated_at",
    projects.map(([id, scope, name, description, status, due, archived]) => [
      id,
      scope,
      name,
      nameKey(name),
      description,
      status,
      due === null ? null : date(due),
      archived === null ? null : at(archived),
      at(-9),
      at(-1),
    ]),
  );
  await add(
    "project_members",
    "workspace_id, project_id, user_id, role, assigned_at, updated_at",
    [
      ...projects.map(([id, scope, , , , , , lead]) => [
        scope,
        id,
        demoId(lead),
        "lead",
        at(-9),
        at(-9),
      ]),
      [transit, rail, demoId(4), "member", at(-8), at(-8)],
      [transit, rail, demoId(2), "member", at(-8), at(-8)],
      [transit, accessibility, demoId(2), "member", at(-8), at(-8)],
    ],
  );
  const milestones = [
    [rail, "Record and replay the operator feed", -4, "completed"],
    [rail, "Run overnight arrival accuracy checks", 7, "in_progress"],
    [rail, "Publish station pilot and rollback runbook", 21, "planned"],
    [accessibility, "Audit lift outage announcements", 9, "in_progress"],
    [accessibility, "Run keyboard and screen reader study", 25, "planned"],
    [archive, "Deliver final timetable to conductors", -4, "completed"],
    [sensors, "Calibrate conductivity baselines", 15, "planned"],
  ] as const;
  await add(
    "milestones",
    "id, project_id, title, due_date, status, created_at, updated_at",
    milestones.map(([project, title, due, state], i) => [
      demoId(400 + i),
      project,
      title,
      date(due),
      state,
      at(-8),
      at(-3),
    ]),
  );

  const closed = demoId(500);
  const active = demoId(501);
  const planned = demoId(502);
  await add(
    "sprints",
    "id, project_id, name, start_date, end_date, status, version, created_by, created_at, updated_at, closed_at, closed_completed_task_count, closed_total_eligible_task_count",
    [
      [
        closed,
        rail,
        "Feed Replay Baseline",
        date(-8),
        date(-3),
        "closed",
        2,
        demoId(3),
        at(-9),
        at(-3),
        at(-3),
        2,
        3,
      ],
      [
        active,
        rail,
        "Arrival Reliability Pilot",
        date(-2),
        date(8),
        "active",
        1,
        demoId(3),
        at(-8),
        at(-2),
        null,
        null,
        null,
      ],
      [
        planned,
        rail,
        "Passenger Rollout Readiness",
        date(9),
        date(20),
        "planned",
        1,
        demoId(3),
        at(-8),
        at(-8),
        null,
        null,
        null,
      ],
      [
        demoId(503),
        sensors,
        "Bridge Station Calibration",
        date(1),
        date(10),
        "planned",
        1,
        demoId(6),
        at(-8),
        at(-8),
        null,
        null,
        null,
      ],
    ],
  );

  // Related work in one project crosses the default page size and exercises board order and filters.
  const stationWork = [
    "Remove duplicate arrival estimates",
    "Measure cancelled trip latency",
    "Record snapshot for overnight replay",
    "Handle short turns on the westbound platform",
    "Normalize timezone offsets in feed messages",
    "Document incident response for stale arrivals",
    "Alert when stop updates stop arriving",
    "Retain vehicle reassignment metadata",
    "Add estimated arrival rounding tests",
    "Audit station aliases for map search",
    "Publish lag chart for operator feed",
    "Validate daylight saving transition",
    "Split long journeys at their final stop",
    "Review stop sequence rollback behavior",
    "Cap untrusted prediction payload sizes",
    "Document schema changes for consumers",
    "Compare pilot arrival error by station",
    "Reconcile unknown platform identifiers",
    "Verify alerts during tunnel maintenance",
    "Check elevator outage overlay at Union Quay",
    "Add availability check to on-call runbook",
    "Handle train coupling and split events",
    "Prevent stale platform display after refresh",
    "Add telemetry tags for missed connections",
    "Check empty result at end of service",
    "Evaluate memory use during replay",
    "Confirm recovery after brief provider outage",
    "Add contract fixture for weekend routing",
    "Test live update with a screen reader",
    "Review the café concourse wayfinding copy",
    "Tune the quarterly reliability report",
    "Prepare first-day station pilot checklist",
  ];
  const states = ["backlog", "todo", "in_progress", "done"] as const;
  const priorities = ["high", "medium", "low"] as const;
  const railTasks: Row[] = stationWork.map((title, i) => {
    const sprint = i < 12 ? active : i < 20 ? planned : null;
    const status =
      sprint === active
        ? states[1 + (i % 3)]!
        : sprint === planned
          ? states[i % 2]!
          : states[i % 4]!;
    return [
      demoId(1000 + i),
      rail,
      sprint,
      i % 5 === 0 ? null : demoId(i % 2 === 0 ? 3 : 4),
      demoId(3),
      title,
      nameKey(title),
      `Rail Arrival API pilot. ${title} and record observations with replay timestamps for the service handoff.`,
      status,
      priorities[i % priorities.length]!,
      i % 5 === 0 ? null : date(i - 6),
      (i + 1) * 1024,
      i === 2 ? 3 : 1,
      at(-2),
      at(-1),
      null,
    ];
  });
  const edgeTasks = [
    [
      1050,
      rail,
      closed,
      3,
      "Capture Harbor Central reference feed",
      "done",
      1024,
      3,
      -3,
      null,
    ],
    [
      1051,
      rail,
      closed,
      4,
      "Build replay assertions for platform changes",
      "done",
      2048,
      1,
      -3,
      null,
    ],
    [
      1052,
      rail,
      null,
      3,
      "Revisit attribution for diverted services",
      "backlog",
      65536,
      2,
      -3,
      null,
    ],
    [
      1053,
      rail,
      null,
      null,
      "Remove obsolete feed polling proposal",
      "backlog",
      null,
      2,
      -1,
      -1,
    ],
    [
      1054,
      accessibility,
      null,
      4,
      "Audit step-free route for Pier Junction",
      "in_progress",
      1024,
      1,
      -1,
      null,
    ],
    [
      1055,
      archive,
      null,
      3,
      "Freeze operator-facing field headings",
      "done",
      1024,
      1,
      -4,
      null,
    ],
    [
      1056,
      sensors,
      demoId(503),
      6,
      "Compare temperature offsets at Cedar Bridge",
      "todo",
      1024,
      1,
      -1,
      null,
    ],
  ] as const;
  await add(
    "tasks",
    "id, project_id, sprint_id, assignee_id, created_by, title, title_key, description, status, priority, due_date, position, version, created_at, updated_at, deleted_at",
    [
      ...railTasks,
      ...edgeTasks.map(
        ([
          id,
          project,
          sprint,
          assignee,
          title,
          state,
          position,
          version,
          updated,
          deleted,
        ]) => [
          demoId(id),
          project,
          sprint,
          assignee === null ? null : demoId(assignee),
          project === sensors ? demoId(6) : demoId(3),
          title,
          nameKey(title),
          null,
          state,
          "medium",
          null,
          position,
          version,
          at(-8),
          at(updated),
          deleted === null ? null : at(deleted),
        ],
      ),
    ],
  );
  await add(
    "task_events",
    "id, project_id, task_id, actor_id, old_status, new_status, task_version, created_at",
    [
      [
        demoId(1100),
        rail,
        demoId(1002),
        demoId(3),
        "todo",
        "in_progress",
        2,
        at(-1.5),
      ],
      [
        demoId(1101),
        rail,
        demoId(1002),
        demoId(4),
        "in_progress",
        "done",
        3,
        at(-1),
      ],
      [
        demoId(1102),
        rail,
        demoId(1050),
        demoId(3),
        "todo",
        "in_progress",
        2,
        at(-5),
      ],
      [
        demoId(1103),
        rail,
        demoId(1050),
        demoId(3),
        "in_progress",
        "done",
        3,
        at(-4),
      ],
      [
        demoId(1104),
        rail,
        demoId(1052),
        demoId(3),
        "todo",
        "backlog",
        2,
        at(-3),
      ],
    ],
  );

  const installation = demoId(700);
  const publicFixture = demoId(701);
  const archivedFixture = demoId(702);
  // Reserved synthetic numbers, inaccessible installations and no scheduled worker work.
  const providerId = (offset: number) =>
    String(9_000_000_000_000_000_000n + BigInt(offset));
  await add(
    "github_installations",
    "id, workspace_id, github_installation_id, github_app_id, account_github_id, account_login, access_status, last_verified_at",
    [
      [
        installation,
        transit,
        providerId(1),
        providerId(2),
        providerId(3),
        "codesync-demo-fixture",
        "hold",
        at(-6),
      ],
    ],
  );
  await add(
    "repositories",
    "id, workspace_id, project_id, installation_id, github_repo_id, full_name, visibility, default_branch, access_status, sync_status, sync_next_attempt_at, last_attempted_at, synced_at, last_verified_at, coverage_gap",
    [
      [
        publicFixture,
        transit,
        rail,
        installation,
        providerId(4),
        "codesync-demo-fixture/rail-arrival-api",
        "public",
        "main",
        "hold",
        "failed",
        null,
        at(-5),
        at(-7),
        at(-6),
        true,
      ],
      [
        archivedFixture,
        transit,
        archive,
        installation,
        providerId(5),
        "codesync-demo-fixture/timetable-export",
        "private",
        "main",
        "revoked",
        "synced",
        null,
        at(-6),
        at(-6),
        at(-6),
        false,
      ],
    ],
  );
  const sha = (value: string) =>
    createHash("sha1").update(`codesync-demo:${value}`).digest("hex");
  const commits = [
    "Trace prediction age across feed retries",
    "Cover platform change during short turn",
    "Render unknown arrival as unavailable",
    "Keep overnight replay fixtures small",
    "Document the initial pilot rollout",
    "Freeze legacy timetable export fields",
  ];
  await add(
    "commits",
    "repository_id, sha, message, author_github_id, provider_authored_at, committed_at, first_seen_at, updated_at, last_synced_at",
    commits.map((message, i) => [
      i === 5 ? archivedFixture : publicFixture,
      sha(message),
      message,
      i % 3 === 0 ? null : providerId(10 + (i % 2)),
      at(-12 + i),
      at(-12 + i),
      at(-6),
      at(-6),
      at(-6),
    ]),
  );
  const pullRequests = [
    ["Trace retry delay in station predictions", "open", null],
    ["Handle sparse weekend platform data", "closed", -8],
    ["Add overnight replay assertions", "merged", -7],
  ] as const;
  await add(
    "pull_requests",
    "id, repository_id, github_pr_id, number, title, state, head_ref, base_ref, head_sha, base_sha, author_github_id, provider_created_at, provider_updated_at, provider_closed_at, merged_at, last_synced_at",
    pullRequests.map(([title, state, closedAt], i) => [
      demoId(710 + i),
      publicFixture,
      providerId(30 + i),
      i + 1,
      title,
      state,
      `pilot/rail-${i + 1}`,
      "main",
      sha(commits[i]!),
      sha(commits[4]!),
      providerId(10),
      at(-10),
      at(closedAt ?? -6),
      closedAt === null ? null : at(closedAt),
      state === "merged" ? at(-7) : null,
      at(-6),
    ]),
  );
  await add(
    "webhook_deliveries",
    "delivery_id, event, github_installation_id, github_repo_id, workspace_id, installation_id, payload_digest, status, attempt_count, failure_count, next_attempt_at, completed_at, received_at, updated_at",
    [
      [
        demoId(730),
        "ping",
        null,
        null,
        null,
        null,
        randomBytes(32),
        "processed",
        0,
        0,
        null,
        at(-8),
        at(-8),
        at(-8),
      ],
      [
        demoId(731),
        "push",
        providerId(1),
        providerId(4),
        transit,
        installation,
        randomBytes(32),
        "failed",
        5,
        5,
        null,
        at(-5),
        at(-6),
        at(-5),
      ],
    ],
  );
  return inserted;
}
