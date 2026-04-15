"""
Hermes Agent — Web UI server.

Provides a FastAPI backend serving the Vite/React frontend and REST API
endpoints for managing configuration, environment variables, and sessions.

Usage:
    python -m hermes_cli.main web          # Start on http://127.0.0.1:9119
    python -m hermes_cli.main web --port 8080
"""

from __future__ import annotations

import json
import logging
import os
import secrets
import sys
import time
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).parent.parent.resolve()
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))

from hermes_cli import __release_date__, __version__
from hermes_cli.config import (
    check_config_version,
    get_config_path,
    get_env_path,
    get_hermes_home,
    load_config,
    load_env,
    redact_key,
    remove_env_value,
    save_config,
    save_env_value,
)
from hermes_cli.enterprise_auth import (
    PUBLIC_API_PATHS,
    ensure_default_admin,
    get_db,
    resolve_identity_from_request,
)
from hermes_cli.web_server_cron_skills import create_cron_skills_router
from hermes_cli.web_server_enterprise import create_enterprise_router
from hermes_cli.web_server_sessions_logs import create_sessions_logs_router
import hermes_cli.web_server_config_env as _config_env
from hermes_cli.web_server_config_env import (
    CONFIG_SCHEMA,
    _CATEGORY_ORDER,
    _build_schema_from_config,
    _normalize_config_for_web,
    create_config_env_router,
)
from gateway.status import get_running_pid, read_runtime_status

from contextlib import asynccontextmanager

try:
    from fastapi import FastAPI, Request
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
    from fastapi.staticfiles import StaticFiles
except ImportError:
    raise SystemExit(
        "Web UI requires fastapi and uvicorn.\n"
        "Run 'hermes web' to auto-install, or: pip install hermes-agent[web]"
    )

WEB_DIST = Path(__file__).parent / "web_dist"
_log = logging.getLogger(__name__)

@asynccontextmanager
async def app_lifespan(_app: FastAPI):
    db = get_db()
    try:
        ensure_default_admin(db)
        db.purge_expired_auth_sessions()
        yield
    finally:
        db.close()


app = FastAPI(title="Hermes Agent", version=__version__, lifespan=app_lifespan)

# ---------------------------------------------------------------------------
# Legacy session token kept only for transitional compatibility in tests and
# local bootstrap flows. Enterprise auth uses cookie-backed admin sessions.
# ---------------------------------------------------------------------------
_SESSION_TOKEN = secrets.token_urlsafe(32)

_GATEWAY_HEALTH_URL = os.getenv("GATEWAY_HEALTH_URL")
_GATEWAY_HEALTH_TIMEOUT = float(os.getenv("GATEWAY_HEALTH_TIMEOUT", "3"))


# Wrapper kept in this module so tests can monkeypatch hermes_cli.web_server
# directly while the actual implementation lives in the extracted module.
def _denormalize_config_from_web(config: dict) -> dict:
    return _config_env._denormalize_config_from_web(config, load_config_fn=load_config)


# Wrapper kept in this module so tests can monkeypatch hermes_cli.web_server
# directly while the actual implementation lives in the extracted module.
def _probe_gateway_health() -> tuple[bool, dict | None]:
    return _config_env._probe_gateway_health(
        health_url=_GATEWAY_HEALTH_URL,
        health_timeout=_GATEWAY_HEALTH_TIMEOUT,
        urllib_request=urllib.request,
        json_module=json,
    )


app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(localhost|127\.0\.0\.1)(:\d+)?$",
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.middleware("http")
async def auth_middleware(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/") and path not in PUBLIC_API_PATHS:
        identity = await resolve_identity_from_request(request, _SESSION_TOKEN)
        if identity is None:
            return JSONResponse(
                status_code=401,
                content={"detail": "Unauthorized"},
            )
        request.state.admin_identity = identity
    return await call_next(request)


app.include_router(create_enterprise_router(_SESSION_TOKEN))
app.include_router(create_config_env_router(_SESSION_TOKEN, sys.modules[__name__]))
app.include_router(create_sessions_logs_router(_SESSION_TOKEN, sys.modules[__name__]))
app.include_router(create_cron_skills_router(_SESSION_TOKEN, sys.modules[__name__]))


def mount_spa(application: FastAPI):
    """Mount the built SPA. Falls back to index.html for client-side routing."""
    if not WEB_DIST.exists():
        @application.get("/{full_path:path}")
        async def no_frontend(full_path: str):
            return JSONResponse(
                {"error": "Frontend not built. Run: cd web && npm run build"},
                status_code=404,
            )

        return

    _index_path = WEB_DIST / "index.html"

    def _serve_index():
        """Return index.html with no-store headers for the authenticated SPA."""
        html = _index_path.read_text()
        return HTMLResponse(
            html,
            headers={"Cache-Control": "no-store, no-cache, must-revalidate"},
        )

    application.mount("/assets", StaticFiles(directory=WEB_DIST / "assets"), name="assets")

    @application.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        file_path = WEB_DIST / full_path
        if (
            full_path
            and file_path.resolve().is_relative_to(WEB_DIST.resolve())
            and file_path.exists()
            and file_path.is_file()
        ):
            return FileResponse(file_path)
        return _serve_index()


mount_spa(app)


def start_server(
    host: str = "127.0.0.1",
    port: int = 9119,
    open_browser: bool = True,
    allow_public: bool = False,
):
    """Start the web UI server."""
    import uvicorn

    _LOCALHOST = ("127.0.0.1", "localhost", "::1")
    if host not in _LOCALHOST and not allow_public:
        raise SystemExit(
            f"Refusing to bind to {host} — the dashboard exposes API keys "
            f"and config without robust authentication.\n"
            f"Use --insecure to override (NOT recommended on untrusted networks)."
        )
    if host not in _LOCALHOST:
        _log.warning(
            "Binding to %s with --insecure — the dashboard has no robust "
            "authentication. Only use on trusted networks.",
            host,
        )

    if open_browser:
        import threading
        import webbrowser

        def _open():
            import time as _t

            _t.sleep(1.0)
            webbrowser.open(f"http://{host}:{port}")

        threading.Thread(target=_open, daemon=True).start()

    print(f"  Hermes Web UI → http://{host}:{port}")
    uvicorn.run(app, host=host, port=port, log_level="warning")
