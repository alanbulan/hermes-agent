# Enterprise Baseline Handoff

## Branch

- `handoff/enterprise-baseline-20260415`

## What is included

This baseline intentionally packages both:
1. the current codebase changes for the enterprise internal-control-plane work
2. Claude development continuity artifacts needed for cross-machine handoff

Included handoff artifacts:
- `handoff/approved-enterprise-roadmap.md`
- `handoff/claude-project-state/` (Claude JSONL sessions, tool results, subagent traces, memory)
- `/.plans/enterprise-dashboard-progress.md`
- `handoff/NEXT_MACHINE_START_PROMPT.md`

Important handoff rule:
- On the next machine, start Claude with the instructions in `handoff/NEXT_MACHINE_START_PROMPT.md` first, before doing any new implementation work.

## Current implementation status

### Completed
- Enterprise Ant Design shell
- Login page
- First-run setup gate and setup page
- Admin users page
- Teams page
- Roles page
- Audit page
- Enterprise status dashboard redesign
- Sessions / Config / Env / Logs / Analytics / Cron / Skills enterprise migrations
- Backend auth/session/audit persistence
- Backend roles/teams persistence
- Backend API token persistence and endpoints
- Dashboard route modularization
- Route-level lazy loading and initial shared-chunk optimization
- zh-CN terminology pass across enterprise UI

### Current backend state
- `hermes_state.py` now contains:
  - admin users
  - auth sessions
  - audit events
  - roles / user_roles
  - teams / team_members
  - api_tokens
- `hermes_cli/enterprise_auth.py` contains auth/setup/permission helpers
- `hermes_cli/web_server_enterprise.py` contains enterprise auth/admin/audit/setup/roles/teams/api-token routes
- `hermes_cli/web_server.py` is now mostly wiring/entrypoint
- `hermes_cli/web_server_config_env.py`
- `hermes_cli/web_server_sessions_logs.py`
- `hermes_cli/web_server_cron_skills.py`

### Current frontend state
- `web/src/App.tsx` uses lazy-loaded shell/setup/login gating
- `web/src/ProtectedEnterpriseApp.tsx` holds protected lazy routes
- `web/src/lib/auth.tsx` manages auth/bootstrap/setup state
- `web/src/lib/api.ts` contains enterprise frontend API contract bindings

## Validation status

### Backend tests
Passed:
- `tests/test_hermes_state.py`
- `tests/hermes_cli/test_web_server.py`

Most recent result before handoff:
- `228 passed`

### Frontend build
Passed:
- `cd web && npm run build`

### Browser/smoke validation
Validated at least once during this session:
- first-run setup
- login/logout
- dashboard
- sessions
- config
- env/providers
- roles
- audit

Teams had a prior API contract blocker during smoke, which was fixed in backend by returning:
- `items`
- `available_roles`
- `available_users`

Teams should be re-smoked on the next machine.

## Local environment that was set up

### Python runtime
Installed locally for continuity:
- `~/.local/runtime/python/current`
- Python version: `3.11.15`

Shell PATH updated in:
- `~/.zshrc`

### Project venv
- `/Users/mac/dev/hermes/.venv`

## Runbook on the next machine

### Backend
```bash
cd /path/to/hermes
source .venv/bin/activate
python -m hermes_cli.main dashboard --no-open
```

### Frontend dev
```bash
cd /path/to/hermes/web
npm run dev
```

### Tests
```bash
cd /path/to/hermes
.venv/bin/pytest tests/test_hermes_state.py tests/hermes_cli/test_web_server.py -q
```

### Frontend build
```bash
cd /path/to/hermes/web
npm run build
```

## Next recommended work

See the live tracker:
- `/.plans/enterprise-dashboard-progress.md`

Top remaining items:
- service/API token management UI
- teams/roles full edit/delete flows
- browser golden-path verification on clean environment
- further shared bundle optimization if needed

## Important note

This branch includes raw Claude project/session continuity data in `handoff/claude-project-state/` by explicit request so another Claude-on-next-machine workflow can continue with maximum context.
