# CodeSync project structure

The tree describes the Phase 4+ layout for all nine functional domains. The standalone Module 01 foundation creates only the application paths needed for identity, profiles, and their verification. Create later paths when their modules are approved.

```text
developers_collab/
├── .agents/
│   └── skills/
│       ├── application-security/SKILL.md
│       ├── backend-development/SKILL.md
│       ├── code-review/SKILL.md
│       ├── database-engineering/SKILL.md
│       ├── frontend-development/SKILL.md
│       ├── implementation-planning/SKILL.md
│       └── testing-and-quality/SKILL.md
├── .github/
│   └── workflows/                         # CI and approved deployment
├── frontend/
│   ├── src/
│   │   ├── app/                           # Router, guards, providers
│   │   ├── layouts/
│   │   ├── components/common/             # Shared accessible UI
│   │   ├── features/
│   │   │   ├── auth/
│   │   │   ├── profile/
│   │   │   ├── workspaces/
│   │   │   ├── projects/
│   │   │   ├── repositories/
│   │   │   ├── tasks/
│   │   │   ├── reviews/
│   │   │   ├── channels/
│   │   │   └── analytics/
│   │   ├── services/api.ts                # Shared HTTP transport
│   │   ├── styles/                        # Theme and global styles
│   │   └── main.tsx
│   ├── index.html
│   ├── package.json
│   ├── tsconfig.json
│   └── vite.config.ts
├── backend/
│   ├── src/
│   │   ├── config/                        # Typed environment and limits
│   │   ├── database/                      # Pool and transaction support
│   │   ├── middleware/
│   │   ├── modules/
│   │   │   ├── auth/
│   │   │   ├── profile/
│   │   │   ├── workspaces/
│   │   │   ├── projects/
│   │   │   ├── repositories/
│   │   │   ├── tasks/
│   │   │   ├── reviews/
│   │   │   ├── channels/
│   │   │   └── analytics/
│   │   ├── integrations/
│   │   │   ├── github/
│   │   │   └── mail/
│   │   ├── realtime/                      # Socket.IO transport and policy wiring
│   │   ├── workers/                       # Durable webhook processing
│   │   ├── app.ts
│   │   └── server.ts
│   ├── test/integration/                  # Real Express and disposable PostgreSQL
│   ├── package.json
│   └── tsconfig.json
├── database/
│   ├── migrations/
│   ├── schema.sql                         # Generated reference, when introduced
│   └── seed.sql                           # Synthetic development fixtures
├── docs/
│   ├── ASSUMPTIONS_AND_QUESTIONS.md
│   ├── BACKEND_RULES.md
│   ├── DATABASE_RULES.md
│   ├── FRONTEND_RULES.md
│   └── openapi.yaml
├── tests/e2e/                             # Cross-application browser flows
├── .env.example
├── .gitignore
├── package.json                           # Proposed npm workspace and shared scripts
├── package-lock.json                      # One workspace lockfile
├── AGENTS.md
├── ARCHITECTURE.md
├── Codesync sys arch.pdf
├── CONSTRAINTS.md
├── DEVELOPMENT_WORKFLOW.md
├── PROJECT_STRUCTURE.md
├── README.md
└── SECURITY.md
```

Within frontend features, colocate route pages, feature components, hooks, typed API functions and tests. Introduce subdirectories when the number of files warrants them. App-level routes compose pages and guard access for navigation. Shared UI and API transport remain independent of feature internals.

Inside a backend feature use `<feature>.routes.ts`, `<feature>.controller.ts`, `<feature>.service.ts`, `<feature>.repository.ts` and `<feature>.schema.ts` as applicable. Keep unit tests near behavior. Prefer a module's public service or read contract for cross-module calls. Wiring for REST belongs in `app.ts` and feature routers. Use `server.ts` for process lifecycle and `realtime/` for socket transport. Keep shared middleware narrowly scoped and avoid broad utility or type directories. PostgreSQL runtime code belongs to the backend. Migrations own database shape and seeds target development/test databases only.

Keep unapproved package, tooling and deployment choices provisional. Follow [.agents skill discovery](https://learn.chatgpt.com/docs/build-skills) and [AGENTS.md discovery](https://learn.chatgpt.com/docs/agent-configuration/agents-md) when the source directory is established as a Git repository.
