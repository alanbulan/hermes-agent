# Enterprise Edition Spec Tracker

## Source of truth

This tracker is the repo-local execution companion to the approved enterprise roadmap in:
- `/Users/mac/.claude/plans/curious-sniffing-kernighan.md`

Hard scope decisions already approved:
- Internal B-end product for a **single organization / intranet deployment**
- **Ant Design** as the enterprise UI foundation
- **Local admin login first**, SSO later
- Keep Hermes core capability layer; rebuild the enterprise control plane around it

## Anti-drift rules

Before starting any new implementation batch, map it to one of the phases below.
If a change does not clearly advance one of these checked items, defer it.

1. Do not add unrelated product features outside enterprise control-plane scope.
2. Prefer **extracting modules** over growing `hermes_cli/web_server.py` further.
3. Prefer **standard enterprise admin patterns** over bespoke frontend styling.
4. Keep backend/API compatibility unless the spec explicitly calls for a contract change.
5. Every merged batch must update this file's status.

## Phase 1 — Enterprise foundation

### Status: mostly complete

- [x] Introduce Ant Design into the web app
- [x] Replace top-nav shell with enterprise sidebar/header shell
- [x] Add login page
- [x] Switch frontend from injected token auth to cookie session auth
- [x] Add local admin authentication
- [x] Add `admin_users` persistence
- [x] Add `auth_sessions` persistence
- [x] Add baseline permissions model (`platform_admin`, `org_admin`, `operator`, `analyst`, `viewer`)
- [x] Add admin users page
- [x] Add audit log page
- [ ] Replace default weak bootstrap credentials with a first-run secure setup flow

## Phase 2 — Permissions and audit

### Status: in progress

- [x] Add `audit_events` persistence
- [x] Record auth login/logout/login_failed audit events
- [x] Record config/env/cron/skills/session-delete audit events
- [x] Enforce permission checks on sensitive dashboard APIs
- [x] Add tests for cookie auth, audit listing, admin creation, viewer denial
- [x] Add first-class `roles` table
- [x] Add `user_roles` table
- [x] Add `teams` table
- [x] Add `team_members` table
- [x] Add roles/teams management UI
- [ ] Add service/API token management

## Phase 3 — Enterprise page migration

### Status: in progress

Completed / usable in enterprise style:
- [x] App shell
- [x] Login page
- [x] First-run setup page
- [x] Admin users page
- [x] Teams page
- [x] Roles page
- [x] Audit page
- [x] Status dashboard redesign
- [x] Sessions page
- [x] Config page
- [x] Env / Providers page
- [x] Logs page
- [x] Analytics page
- [x] Cron page
- [x] Skills / Toolsets page

Still pending or only partially migrated:
- [ ] Full zh-CN terminology audit for all new enterprise screens

## Phase 4 — Hardening and operability

### Status: in progress

- [x] Python 3.11 runtime installed under `~/.local/runtime/python/current`
- [x] Project virtualenv created at `/Users/mac/dev/hermes/.venv`
- [x] Backend tests passing (`tests/test_hermes_state.py`, `tests/hermes_cli/test_web_server.py`)
- [x] Frontend build passing (`web/npm run build`)
- [ ] Browser golden-path verification of enterprise console flows
- [ ] Replace FastAPI `@app.on_event` usage with lifespan handlers
- [ ] Reduce large frontend bundle via route/component code splitting
- [x] Add initialization / onboarding flow for first admin setup

## Current implementation snapshot

### Backend
- `hermes_state.py` now carries enterprise auth/session/audit persistence plus roles/teams persistence.
- `hermes_cli/enterprise_auth.py` contains auth / permission / setup / audit helpers.
- `hermes_cli/web_server_enterprise.py` contains auth/admin/audit plus setup/roles/teams enterprise routes.
- `hermes_cli/web_server_config_env.py` contains config/env/provider routes.
- `hermes_cli/web_server_sessions_logs.py` contains session/logs/analytics routes.
- `hermes_cli/web_server_cron_skills.py` contains cron/skills/toolsets routes.
- `hermes_cli/web_server.py` is now primarily entrypoint/wiring, not the main business-logic dump.

### Frontend
- `web/src/App.tsx` now uses an enterprise shell plus first-run setup gating.
- `web/src/lib/auth.tsx` owns login/session/bootstrap/setup state.
- `web/src/pages/StatusPage.tsx`, `SessionsPage.tsx`, `ConfigPage.tsx`, `EnvPage.tsx`, `LogsPage.tsx`, `AnalyticsPage.tsx`, `CronPage.tsx`, and `SkillsPage.tsx` are migrated to enterprise patterns.
- `web/src/pages/TeamsPage.tsx` and `RolesPage.tsx` now exist.
- zh-CN terminology pass is largely complete; the remaining gap is full browser golden-path verification plus incremental UX polish.
- Lazy routing and manual chunking are in place; the remaining performance gap is further shrinking the large shared Ant Design/table/icon chunks if still needed.

## Next parallel batch

### Backend track
- [ ] Add full edit/delete flows for teams and roles from the UI (not just create/list/membership basics)
- [ ] Add service/API token management UI on top of the new backend endpoints
- [ ] Refine token scope model if machine-token scopes need to diverge from human permission names

### Frontend track A
- [ ] Browser-verify Teams page end-to-end after backend contract fix
- [ ] Browser-verify clean first-run setup/login/status/config/env/roles/audit golden paths on a fresh `HERMES_HOME`

### Frontend track B
- [ ] Continue bundle-size optimization for heavy shared Ant Design/table/icon chunks if needed
- [ ] Normalize shared enterprise widgets/components to reduce duplicated admin UI patterns

### Validation track
- [ ] Browser-test enterprise golden paths end-to-end
- [ ] Re-run backend tests after the next batch
- [ ] Re-run frontend build after the next batch
- [ ] Update this tracker after merging the next batch
