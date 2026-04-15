from __future__ import annotations

import logging
import time
from typing import Any, Optional

from fastapi import APIRouter, HTTPException, Request

from hermes_cli.enterprise_auth import record_audit, require_admin

_log = logging.getLogger(__name__)


def create_sessions_logs_router(legacy_session_token: str, deps: Any) -> APIRouter:
    router = APIRouter()

    @router.get("/api/sessions")
    async def get_sessions(request: Request, limit: int = 20, offset: int = 0):
        await require_admin(request, legacy_session_token, "sessions:view")
        try:
            from hermes_state import SessionDB

            db = SessionDB()
            try:
                sessions = db.list_sessions_rich(limit=limit, offset=offset)
                total = db.session_count()
                now = time.time()
                for session in sessions:
                    session["is_active"] = (
                        session.get("ended_at") is None
                        and (now - session.get("last_active", session.get("started_at", 0))) < 300
                    )
                return {"sessions": sessions, "total": total, "limit": limit, "offset": offset}
            finally:
                db.close()
        except Exception:
            _log.exception("GET /api/sessions failed")
            raise HTTPException(status_code=500, detail="Internal server error")

    @router.get("/api/sessions/search")
    async def search_sessions(request: Request, q: str = "", limit: int = 20):
        await require_admin(request, legacy_session_token, "sessions:view")
        if not q or not q.strip():
            return {"results": []}
        try:
            import re

            from hermes_state import SessionDB

            db = SessionDB()
            try:
                terms = []
                for token in re.findall(r'"[^"]*"|\S+', q.strip()):
                    if token.startswith('"') or token.endswith("*"):
                        terms.append(token)
                    else:
                        terms.append(token + "*")
                prefix_query = " ".join(terms)
                matches = db.search_messages(query=prefix_query, limit=limit)
                seen: dict = {}
                for match in matches:
                    session_id = match["session_id"]
                    if session_id not in seen:
                        seen[session_id] = {
                            "session_id": session_id,
                            "snippet": match.get("snippet", ""),
                            "role": match.get("role"),
                            "source": match.get("source"),
                            "model": match.get("model"),
                            "session_started": match.get("session_started"),
                        }
                return {"results": list(seen.values())}
            finally:
                db.close()
        except Exception:
            _log.exception("GET /api/sessions/search failed")
            raise HTTPException(status_code=500, detail="Search failed")

    @router.get("/api/sessions/{session_id}")
    async def get_session_detail(session_id: str, request: Request):
        await require_admin(request, legacy_session_token, "sessions:view")
        from hermes_state import SessionDB

        db = SessionDB()
        try:
            resolved_session_id = db.resolve_session_id(session_id)
            session = db.get_session(resolved_session_id) if resolved_session_id else None
            if not session:
                raise HTTPException(status_code=404, detail="Session not found")
            return session
        finally:
            db.close()

    @router.get("/api/sessions/{session_id}/messages")
    async def get_session_messages(session_id: str, request: Request):
        await require_admin(request, legacy_session_token, "sessions:view")
        from hermes_state import SessionDB

        db = SessionDB()
        try:
            resolved_session_id = db.resolve_session_id(session_id)
            if not resolved_session_id:
                raise HTTPException(status_code=404, detail="Session not found")
            messages = db.get_messages(resolved_session_id)
            return {"session_id": resolved_session_id, "messages": messages}
        finally:
            db.close()

    @router.delete("/api/sessions/{session_id}")
    async def delete_session_endpoint(session_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "sessions:delete")
        from hermes_state import SessionDB

        db = SessionDB()
        try:
            if not db.delete_session(session_id):
                raise HTTPException(status_code=404, detail="Session not found")
            record_audit(
                action="session.delete",
                resource_type="session",
                request=request,
                resource_id=session_id,
                detail={"session_id": session_id},
                actor=identity,
            )
            return {"ok": True}
        finally:
            db.close()

    @router.get("/api/logs")
    async def get_logs(
        request: Request,
        file: str = "agent",
        lines: int = 100,
        level: Optional[str] = None,
        component: Optional[str] = None,
        search: Optional[str] = None,
    ):
        await require_admin(request, legacy_session_token, "logs:view")
        from hermes_cli.logs import LOG_FILES, _read_tail

        log_name = LOG_FILES.get(file)
        if not log_name:
            raise HTTPException(status_code=400, detail=f"Unknown log file: {file}")
        log_path = deps.get_hermes_home() / "logs" / log_name
        if not log_path.exists():
            return {"file": file, "lines": []}

        try:
            from hermes_logging import COMPONENT_PREFIXES
        except ImportError:
            COMPONENT_PREFIXES = {}

        min_level = level if level and level.upper() != "ALL" else None
        if component and component.lower() != "all":
            comp_prefixes = COMPONENT_PREFIXES.get(component)
            if comp_prefixes is None:
                raise HTTPException(
                    status_code=400,
                    detail=(
                        f"Unknown component: {component}. "
                        f"Available: {', '.join(sorted(COMPONENT_PREFIXES))}"
                    ),
                )
        else:
            comp_prefixes = None

        has_filters = bool(min_level or comp_prefixes or search)
        result = _read_tail(
            log_path,
            min(lines, 500) if not search else 2000,
            has_filters=has_filters,
            min_level=min_level,
            component_prefixes=comp_prefixes,
        )
        if search:
            needle = search.lower()
            result = [line for line in result if needle in line.lower()][-min(lines, 500):]
        return {"file": file, "lines": result}

    @router.get("/api/analytics/usage")
    async def get_usage_analytics(request: Request, days: int = 30):
        await require_admin(request, legacy_session_token, "analytics:view")
        from hermes_state import SessionDB

        db = SessionDB()
        try:
            cutoff = time.time() - (days * 86400)
            cur = db._conn.execute(
                """
                SELECT date(started_at, 'unixepoch') as day,
                       SUM(input_tokens) as input_tokens,
                       SUM(output_tokens) as output_tokens,
                       SUM(cache_read_tokens) as cache_read_tokens,
                       SUM(reasoning_tokens) as reasoning_tokens,
                       COALESCE(SUM(estimated_cost_usd), 0) as estimated_cost,
                       COALESCE(SUM(actual_cost_usd), 0) as actual_cost,
                       COUNT(*) as sessions
                FROM sessions WHERE started_at > ?
                GROUP BY day ORDER BY day
                """,
                (cutoff,),
            )
            daily = [dict(row) for row in cur.fetchall()]

            cur2 = db._conn.execute(
                """
                SELECT model,
                       SUM(input_tokens) as input_tokens,
                       SUM(output_tokens) as output_tokens,
                       COALESCE(SUM(estimated_cost_usd), 0) as estimated_cost,
                       COUNT(*) as sessions
                FROM sessions WHERE started_at > ? AND model IS NOT NULL
                GROUP BY model ORDER BY SUM(input_tokens) + SUM(output_tokens) DESC
                """,
                (cutoff,),
            )
            by_model = [dict(row) for row in cur2.fetchall()]

            cur3 = db._conn.execute(
                """
                SELECT SUM(input_tokens) as total_input,
                       SUM(output_tokens) as total_output,
                       SUM(cache_read_tokens) as total_cache_read,
                       SUM(reasoning_tokens) as total_reasoning,
                       COALESCE(SUM(estimated_cost_usd), 0) as total_estimated_cost,
                       COALESCE(SUM(actual_cost_usd), 0) as total_actual_cost,
                       COUNT(*) as total_sessions
                FROM sessions WHERE started_at > ?
                """,
                (cutoff,),
            )
            totals = dict(cur3.fetchone())

            return {"daily": daily, "by_model": by_model, "totals": totals, "period_days": days}
        finally:
            db.close()

    return router
