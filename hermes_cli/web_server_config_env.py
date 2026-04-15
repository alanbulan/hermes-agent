from __future__ import annotations

import asyncio
import json
import logging
import os
import threading
import time
import urllib.parse
import urllib.request
from typing import Any, Dict, Optional

import yaml
from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from hermes_cli.config import (
    DEFAULT_CONFIG,
    OPTIONAL_ENV_VARS,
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
from hermes_cli.enterprise_auth import record_audit, require_admin

_log = logging.getLogger(__name__)

# Manual overrides for fields that need select options or custom types
_SCHEMA_OVERRIDES: Dict[str, Dict[str, Any]] = {
    "model": {
        "type": "string",
        "description": "Default model (e.g. anthropic/claude-sonnet-4.6)",
        "category": "general",
    },
    "model_context_length": {
        "type": "number",
        "description": "Context window override (0 = auto-detect from model metadata)",
        "category": "general",
    },
    "terminal.backend": {
        "type": "select",
        "description": "Terminal execution backend",
        "options": ["local", "docker", "ssh", "modal", "daytona", "singularity"],
    },
    "terminal.modal_mode": {
        "type": "select",
        "description": "Modal sandbox mode",
        "options": ["sandbox", "function"],
    },
    "tts.provider": {
        "type": "select",
        "description": "Text-to-speech provider",
        "options": ["edge", "elevenlabs", "openai", "neutts"],
    },
    "stt.provider": {
        "type": "select",
        "description": "Speech-to-text provider",
        "options": ["local", "openai", "mistral"],
    },
    "display.skin": {
        "type": "select",
        "description": "CLI visual theme",
        "options": ["default", "ares", "mono", "slate"],
    },
    "display.resume_display": {
        "type": "select",
        "description": "How resumed sessions display history",
        "options": ["minimal", "full", "off"],
    },
    "display.busy_input_mode": {
        "type": "select",
        "description": "Input behavior while agent is running",
        "options": ["queue", "interrupt", "block"],
    },
    "memory.provider": {
        "type": "select",
        "description": "Memory provider plugin",
        "options": ["builtin", "honcho"],
    },
    "approvals.mode": {
        "type": "select",
        "description": "Dangerous command approval mode",
        "options": ["ask", "yolo", "deny"],
    },
    "context.engine": {
        "type": "select",
        "description": "Context management engine",
        "options": ["default", "custom"],
    },
    "human_delay.mode": {
        "type": "select",
        "description": "Simulated typing delay mode",
        "options": ["off", "typing", "fixed"],
    },
    "logging.level": {
        "type": "select",
        "description": "Log level for agent.log",
        "options": ["DEBUG", "INFO", "WARNING", "ERROR"],
    },
    "agent.service_tier": {
        "type": "select",
        "description": "API service tier (OpenAI/Anthropic)",
        "options": ["", "auto", "default", "flex"],
    },
    "delegation.reasoning_effort": {
        "type": "select",
        "description": "Reasoning effort for delegated subagents",
        "options": ["", "low", "medium", "high"],
    },
}

# Categories with fewer fields get merged into "general" to avoid tab sprawl.
_CATEGORY_MERGE: Dict[str, str] = {
    "privacy": "security",
    "context": "agent",
    "skills": "agent",
    "cron": "agent",
    "network": "agent",
    "checkpoints": "agent",
    "approvals": "security",
    "human_delay": "display",
    "smart_model_routing": "agent",
}

# Display order for tabs — unlisted categories sort alphabetically after these.
_CATEGORY_ORDER = [
    "general", "agent", "terminal", "display", "delegation",
    "memory", "compression", "security", "browser", "voice",
    "tts", "stt", "logging", "discord", "auxiliary",
]

_reveal_timestamps: list[float] = []
_REVEAL_MAX_PER_WINDOW = 5
_REVEAL_WINDOW_SECONDS = 30

_GATEWAY_HEALTH_URL = os.getenv("GATEWAY_HEALTH_URL")
_GATEWAY_HEALTH_TIMEOUT = float(os.getenv("GATEWAY_HEALTH_TIMEOUT", "3"))

_EMPTY_MODEL_INFO: dict = {
    "model": "",
    "provider": "",
    "auto_context_length": 0,
    "config_context_length": 0,
    "effective_context_length": 0,
    "capabilities": {},
}


class ConfigUpdate(BaseModel):
    config: dict


class EnvVarUpdate(BaseModel):
    key: str
    value: str


class EnvVarDelete(BaseModel):
    key: str


class EnvVarReveal(BaseModel):
    key: str


class RawConfigUpdate(BaseModel):
    yaml_text: str


class OAuthSubmitBody(BaseModel):
    session_id: str
    code: str


def _infer_type(value: Any) -> str:
    """Infer a UI field type from a Python value."""
    if isinstance(value, bool):
        return "boolean"
    if isinstance(value, int):
        return "number"
    if isinstance(value, float):
        return "number"
    if isinstance(value, list):
        return "list"
    if isinstance(value, dict):
        return "object"
    return "string"


def _build_schema_from_config(
    config: Dict[str, Any],
    prefix: str = "",
) -> Dict[str, Dict[str, Any]]:
    """Walk DEFAULT_CONFIG and produce a flat dot-path → field schema dict."""
    schema: Dict[str, Dict[str, Any]] = {}
    for key, value in config.items():
        full_key = f"{prefix}.{key}" if prefix else key

        if full_key in ("_config_version",):
            continue

        if prefix:
            category = prefix.split(".")[0]
        elif isinstance(value, dict):
            category = key
        else:
            category = "general"

        if isinstance(value, dict):
            schema.update(_build_schema_from_config(value, full_key))
        else:
            entry: Dict[str, Any] = {
                "type": _infer_type(value),
                "description": full_key.replace(".", " → ").replace("_", " ").title(),
                "category": category,
            }
            if full_key in _SCHEMA_OVERRIDES:
                entry.update(_SCHEMA_OVERRIDES[full_key])
            entry["category"] = _CATEGORY_MERGE.get(entry["category"], entry["category"])
            schema[full_key] = entry
    return schema


CONFIG_SCHEMA = _build_schema_from_config(DEFAULT_CONFIG)

_mcl_entry = _SCHEMA_OVERRIDES["model_context_length"]
_ordered_schema: Dict[str, Dict[str, Any]] = {}
for _k, _v in CONFIG_SCHEMA.items():
    _ordered_schema[_k] = _v
    if _k == "model":
        _ordered_schema["model_context_length"] = _mcl_entry
CONFIG_SCHEMA = _ordered_schema


def _normalize_config_for_web(config: Dict[str, Any]) -> Dict[str, Any]:
    """Normalize config for the web UI."""
    config = dict(config)
    model_val = config.get("model")
    if isinstance(model_val, dict):
        ctx_len = model_val.get("context_length", 0)
        config["model"] = model_val.get("default", model_val.get("name", ""))
        config["model_context_length"] = ctx_len if isinstance(ctx_len, int) else 0
    else:
        config["model_context_length"] = 0
    return config


def _denormalize_config_from_web(
    config: Dict[str, Any],
    load_config_fn=load_config,
) -> Dict[str, Any]:
    """Reverse _normalize_config_for_web before saving."""
    config = dict(config)
    config.pop("_model_meta", None)

    ctx_override = config.pop("model_context_length", 0)
    if not isinstance(ctx_override, int):
        try:
            ctx_override = int(ctx_override)
        except (TypeError, ValueError):
            ctx_override = 0

    model_val = config.get("model")
    if isinstance(model_val, str) and model_val:
        try:
            disk_config = load_config_fn()
            disk_model = disk_config.get("model")
            if isinstance(disk_model, dict):
                disk_model["default"] = model_val
                if ctx_override > 0:
                    disk_model["context_length"] = ctx_override
                else:
                    disk_model.pop("context_length", None)
                config["model"] = disk_model
            elif ctx_override > 0:
                config["model"] = {
                    "default": model_val,
                    "context_length": ctx_override,
                }
        except Exception:
            pass
    return config


def _probe_gateway_health(
    health_url: str | None = None,
    health_timeout: float | None = None,
    urllib_request=urllib.request,
    json_module=json,
) -> tuple[bool, dict | None]:
    """Probe the gateway via its HTTP health endpoint (cross-container)."""
    base_url = _GATEWAY_HEALTH_URL if health_url is None else health_url
    timeout = _GATEWAY_HEALTH_TIMEOUT if health_timeout is None else health_timeout
    if not base_url:
        return False, None

    base = base_url.rstrip("/")
    if base.endswith("/health/detailed"):
        base = base[: -len("/health/detailed")]
    elif base.endswith("/health"):
        base = base[: -len("/health")]

    for path in (f"{base}/health/detailed", f"{base}/health"):
        try:
            req = urllib_request.Request(path, method="GET")
            with urllib_request.urlopen(req, timeout=timeout) as resp:
                if resp.status == 200:
                    body = json_module.loads(resp.read())
                    return True, body
        except Exception:
            continue
    return False, None


# ---------------------------------------------------------------------------
# OAuth provider endpoints — status + disconnect + browser flows
# ---------------------------------------------------------------------------


def _truncate_token(value: Optional[str], visible: int = 6) -> str:
    if not value:
        return ""
    s = str(value)
    if "." in s and s.count(".") >= 2:
        s = s.rsplit(".", 1)[-1]
    if len(s) <= visible:
        return s
    return f"…{s[-visible:]}"


def _anthropic_oauth_status() -> Dict[str, Any]:
    try:
        from agent.anthropic_adapter import (
            _HERMES_OAUTH_FILE,
            read_claude_code_credentials,
            read_hermes_oauth_credentials,
        )
    except ImportError:
        read_claude_code_credentials = None  # type: ignore
        read_hermes_oauth_credentials = None  # type: ignore
        _HERMES_OAUTH_FILE = None  # type: ignore

    hermes_creds = None
    if read_hermes_oauth_credentials:
        try:
            hermes_creds = read_hermes_oauth_credentials()
        except Exception:
            hermes_creds = None
    if hermes_creds and hermes_creds.get("accessToken"):
        return {
            "logged_in": True,
            "source": "hermes_pkce",
            "source_label": f"Hermes PKCE ({_HERMES_OAUTH_FILE})",
            "token_preview": _truncate_token(hermes_creds.get("accessToken")),
            "expires_at": hermes_creds.get("expiresAt"),
            "has_refresh_token": bool(hermes_creds.get("refreshToken")),
        }

    cc_creds = None
    if read_claude_code_credentials:
        try:
            cc_creds = read_claude_code_credentials()
        except Exception:
            cc_creds = None
    if cc_creds and cc_creds.get("accessToken"):
        return {
            "logged_in": True,
            "source": "claude_code",
            "source_label": "Claude Code (~/.claude/.credentials.json)",
            "token_preview": _truncate_token(cc_creds.get("accessToken")),
            "expires_at": cc_creds.get("expiresAt"),
            "has_refresh_token": bool(cc_creds.get("refreshToken")),
        }

    env_token = os.getenv("ANTHROPIC_TOKEN") or os.getenv("CLAUDE_CODE_OAUTH_TOKEN")
    if env_token:
        return {
            "logged_in": True,
            "source": "env_var",
            "source_label": "ANTHROPIC_TOKEN environment variable",
            "token_preview": _truncate_token(env_token),
            "expires_at": None,
            "has_refresh_token": False,
        }
    return {"logged_in": False, "source": None}


def _claude_code_only_status() -> Dict[str, Any]:
    try:
        from agent.anthropic_adapter import read_claude_code_credentials
        creds = read_claude_code_credentials()
    except Exception:
        creds = None
    if creds and creds.get("accessToken"):
        return {
            "logged_in": True,
            "source": "claude_code_cli",
            "source_label": "~/.claude/.credentials.json",
            "token_preview": _truncate_token(creds.get("accessToken")),
            "expires_at": creds.get("expiresAt"),
            "has_refresh_token": bool(creds.get("refreshToken")),
        }
    return {"logged_in": False, "source": None}


_OAUTH_PROVIDER_CATALOG: tuple[Dict[str, Any], ...] = (
    {
        "id": "anthropic",
        "name": "Anthropic (Claude API)",
        "flow": "pkce",
        "cli_command": "hermes auth add anthropic",
        "docs_url": "https://docs.claude.com/en/api/getting-started",
        "status_fn": _anthropic_oauth_status,
    },
    {
        "id": "claude-code",
        "name": "Claude Code (subscription)",
        "flow": "external",
        "cli_command": "claude setup-token",
        "docs_url": "https://docs.claude.com/en/docs/claude-code",
        "status_fn": _claude_code_only_status,
    },
    {
        "id": "nous",
        "name": "Nous Portal",
        "flow": "device_code",
        "cli_command": "hermes auth add nous",
        "docs_url": "https://portal.nousresearch.com",
        "status_fn": None,
    },
    {
        "id": "openai-codex",
        "name": "OpenAI Codex (ChatGPT)",
        "flow": "device_code",
        "cli_command": "hermes auth add openai-codex",
        "docs_url": "https://platform.openai.com/docs",
        "status_fn": None,
    },
    {
        "id": "qwen-oauth",
        "name": "Qwen (via Qwen CLI)",
        "flow": "external",
        "cli_command": "hermes auth add qwen-oauth",
        "docs_url": "https://github.com/QwenLM/qwen-code",
        "status_fn": None,
    },
)


def _resolve_provider_status(provider_id: str, status_fn) -> Dict[str, Any]:
    if status_fn is not None:
        try:
            return status_fn()
        except Exception as e:
            return {"logged_in": False, "error": str(e)}
    try:
        from hermes_cli import auth as hauth
        if provider_id == "nous":
            raw = hauth.get_nous_auth_status()
            return {
                "logged_in": bool(raw.get("logged_in")),
                "source": "nous_portal",
                "source_label": raw.get("portal_base_url") or "Nous Portal",
                "token_preview": _truncate_token(raw.get("access_token")),
                "expires_at": raw.get("access_expires_at"),
                "has_refresh_token": bool(raw.get("has_refresh_token")),
            }
        if provider_id == "openai-codex":
            raw = hauth.get_codex_auth_status()
            return {
                "logged_in": bool(raw.get("logged_in")),
                "source": raw.get("source") or "openai_codex",
                "source_label": raw.get("auth_mode") or "OpenAI Codex",
                "token_preview": _truncate_token(raw.get("api_key")),
                "expires_at": None,
                "has_refresh_token": False,
                "last_refresh": raw.get("last_refresh"),
            }
        if provider_id == "qwen-oauth":
            raw = hauth.get_qwen_auth_status()
            return {
                "logged_in": bool(raw.get("logged_in")),
                "source": "qwen_cli",
                "source_label": raw.get("auth_store_path") or "Qwen CLI",
                "token_preview": _truncate_token(raw.get("access_token")),
                "expires_at": raw.get("expires_at"),
                "has_refresh_token": bool(raw.get("has_refresh_token")),
            }
    except Exception as e:
        return {"logged_in": False, "error": str(e)}
    return {"logged_in": False}


_OAUTH_SESSION_TTL_SECONDS = 15 * 60
_oauth_sessions: Dict[str, Dict[str, Any]] = {}
_oauth_sessions_lock = threading.Lock()

try:
    from agent.anthropic_adapter import (
        _OAUTH_CLIENT_ID as _ANTHROPIC_OAUTH_CLIENT_ID,
        _OAUTH_REDIRECT_URI as _ANTHROPIC_OAUTH_REDIRECT_URI,
        _OAUTH_SCOPES as _ANTHROPIC_OAUTH_SCOPES,
        _OAUTH_TOKEN_URL as _ANTHROPIC_OAUTH_TOKEN_URL,
        _generate_pkce as _generate_pkce_pair,
    )
    _ANTHROPIC_OAUTH_AVAILABLE = True
except ImportError:
    _ANTHROPIC_OAUTH_AVAILABLE = False

_ANTHROPIC_OAUTH_AUTHORIZE_URL = "https://claude.ai/oauth/authorize"


def _gc_oauth_sessions() -> None:
    cutoff = time.time() - _OAUTH_SESSION_TTL_SECONDS
    with _oauth_sessions_lock:
        stale = [sid for sid, sess in _oauth_sessions.items() if sess["created_at"] < cutoff]
        for sid in stale:
            _oauth_sessions.pop(sid, None)


def _new_oauth_session(provider_id: str, flow: str) -> tuple[str, Dict[str, Any]]:
    sid = os.urandom(12).hex()
    sess = {
        "session_id": sid,
        "provider": provider_id,
        "flow": flow,
        "created_at": time.time(),
        "status": "pending",
        "error_message": None,
    }
    with _oauth_sessions_lock:
        _oauth_sessions[sid] = sess
    return sid, sess


def _save_anthropic_oauth_creds(access_token: str, refresh_token: str, expires_at_ms: int) -> None:
    from agent.anthropic_adapter import _HERMES_OAUTH_FILE

    payload = {
        "accessToken": access_token,
        "refreshToken": refresh_token,
        "expiresAt": expires_at_ms,
    }
    _HERMES_OAUTH_FILE.parent.mkdir(parents=True, exist_ok=True)
    _HERMES_OAUTH_FILE.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    try:
        import uuid

        from agent.credential_pool import (
            AUTH_TYPE_OAUTH,
            SOURCE_MANUAL,
            PooledCredential,
            load_pool,
        )

        pool = load_pool("anthropic")
        existing = [
            e for e in pool.entries()
            if getattr(e, "source", "").startswith(f"{SOURCE_MANUAL}:dashboard_pkce")
        ]
        for entry in existing:
            try:
                pool.remove_entry(getattr(entry, "id", ""))
            except Exception:
                pass
        pool.add_entry(PooledCredential(
            provider="anthropic",
            id=uuid.uuid4().hex[:6],
            label="dashboard PKCE",
            auth_type=AUTH_TYPE_OAUTH,
            priority=0,
            source=f"{SOURCE_MANUAL}:dashboard_pkce",
            access_token=access_token,
            refresh_token=refresh_token,
            expires_at_ms=expires_at_ms,
        ))
    except Exception as e:
        _log.warning("anthropic pool add (dashboard) failed: %s", e)


def _start_anthropic_pkce() -> Dict[str, Any]:
    if not _ANTHROPIC_OAUTH_AVAILABLE:
        raise HTTPException(status_code=501, detail="Anthropic OAuth not available (missing adapter)")
    verifier, challenge = _generate_pkce_pair()
    sid, sess = _new_oauth_session("anthropic", "pkce")
    sess["verifier"] = verifier
    sess["state"] = verifier
    params = {
        "code": "true",
        "client_id": _ANTHROPIC_OAUTH_CLIENT_ID,
        "response_type": "code",
        "redirect_uri": _ANTHROPIC_OAUTH_REDIRECT_URI,
        "scope": _ANTHROPIC_OAUTH_SCOPES,
        "code_challenge": challenge,
        "code_challenge_method": "S256",
        "state": verifier,
    }
    auth_url = f"{_ANTHROPIC_OAUTH_AUTHORIZE_URL}?{urllib.parse.urlencode(params)}"
    return {
        "session_id": sid,
        "flow": "pkce",
        "auth_url": auth_url,
        "expires_in": _OAUTH_SESSION_TTL_SECONDS,
    }


def _submit_anthropic_pkce(session_id: str, code_input: str) -> Dict[str, Any]:
    with _oauth_sessions_lock:
        sess = _oauth_sessions.get(session_id)
    if not sess or sess["provider"] != "anthropic" or sess["flow"] != "pkce":
        raise HTTPException(status_code=404, detail="Unknown or expired session")
    if sess["status"] != "pending":
        return {"ok": False, "status": sess["status"], "message": sess.get("error_message")}

    parts = code_input.strip().split("#", 1)
    code = parts[0].strip()
    if not code:
        return {"ok": False, "status": "error", "message": "No code provided"}
    state_from_callback = parts[1] if len(parts) > 1 else ""

    exchange_data = json.dumps({
        "grant_type": "authorization_code",
        "client_id": _ANTHROPIC_OAUTH_CLIENT_ID,
        "code": code,
        "state": state_from_callback or sess["state"],
        "redirect_uri": _ANTHROPIC_OAUTH_REDIRECT_URI,
        "code_verifier": sess["verifier"],
    }).encode()
    req = urllib.request.Request(
        _ANTHROPIC_OAUTH_TOKEN_URL,
        data=exchange_data,
        headers={
            "Content-Type": "application/json",
            "User-Agent": "hermes-dashboard/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            result = json.loads(resp.read().decode())
    except Exception as e:
        sess["status"] = "error"
        sess["error_message"] = f"Token exchange failed: {e}"
        return {"ok": False, "status": "error", "message": sess["error_message"]}

    access_token = result.get("access_token", "")
    refresh_token = result.get("refresh_token", "")
    expires_in = int(result.get("expires_in") or 3600)
    if not access_token:
        sess["status"] = "error"
        sess["error_message"] = "No access token returned"
        return {"ok": False, "status": "error", "message": sess["error_message"]}

    expires_at_ms = int(time.time() * 1000) + (expires_in * 1000)
    try:
        _save_anthropic_oauth_creds(access_token, refresh_token, expires_at_ms)
    except Exception as e:
        sess["status"] = "error"
        sess["error_message"] = f"Save failed: {e}"
        return {"ok": False, "status": "error", "message": sess["error_message"]}
    sess["status"] = "approved"
    _log.info("oauth/pkce: anthropic login completed (session=%s)", session_id)
    return {"ok": True, "status": "approved"}


async def _start_device_code_flow(provider_id: str) -> Dict[str, Any]:
    if provider_id == "nous":
        import httpx
        from hermes_cli.auth import PROVIDER_REGISTRY, _request_device_code

        pconfig = PROVIDER_REGISTRY["nous"]
        portal_base_url = (
            os.getenv("HERMES_PORTAL_BASE_URL")
            or os.getenv("NOUS_PORTAL_BASE_URL")
            or pconfig.portal_base_url
        ).rstrip("/")
        client_id = pconfig.client_id
        scope = pconfig.scope

        def _do_nous_device_request():
            with httpx.Client(timeout=httpx.Timeout(15.0), headers={"Accept": "application/json"}) as client:
                return _request_device_code(
                    client=client,
                    portal_base_url=portal_base_url,
                    client_id=client_id,
                    scope=scope,
                )

        device_data = await asyncio.get_event_loop().run_in_executor(None, _do_nous_device_request)
        sid, sess = _new_oauth_session("nous", "device_code")
        sess["device_code"] = str(device_data["device_code"])
        sess["interval"] = int(device_data["interval"])
        sess["expires_at"] = time.time() + int(device_data["expires_in"])
        sess["portal_base_url"] = portal_base_url
        sess["client_id"] = client_id
        threading.Thread(
            target=_nous_poller,
            args=(sid,),
            daemon=True,
            name=f"oauth-poll-{sid[:6]}",
        ).start()
        return {
            "session_id": sid,
            "flow": "device_code",
            "user_code": str(device_data["user_code"]),
            "verification_url": str(device_data["verification_uri_complete"]),
            "expires_in": int(device_data["expires_in"]),
            "poll_interval": int(device_data["interval"]),
        }

    if provider_id == "openai-codex":
        sid, _ = _new_oauth_session("openai-codex", "device_code")
        threading.Thread(
            target=_codex_full_login_worker,
            args=(sid,),
            daemon=True,
            name=f"oauth-codex-{sid[:6]}",
        ).start()
        deadline = time.time() + 10
        while time.time() < deadline:
            with _oauth_sessions_lock:
                s = _oauth_sessions.get(sid)
            if s and (s.get("user_code") or s["status"] != "pending"):
                break
            await asyncio.sleep(0.1)
        with _oauth_sessions_lock:
            s = _oauth_sessions.get(sid, {})
        if s.get("status") == "error":
            raise HTTPException(status_code=500, detail=s.get("error_message") or "device-auth failed")
        if not s.get("user_code"):
            raise HTTPException(status_code=504, detail="device-auth timed out before returning a user code")
        return {
            "session_id": sid,
            "flow": "device_code",
            "user_code": s["user_code"],
            "verification_url": s["verification_url"],
            "expires_in": int(s.get("expires_in") or 900),
            "poll_interval": int(s.get("interval") or 5),
        }

    raise HTTPException(status_code=400, detail=f"Provider {provider_id} does not support device-code flow")


def _nous_poller(session_id: str) -> None:
    from datetime import datetime, timezone

    import httpx

    from hermes_cli.auth import _poll_for_token, refresh_nous_oauth_from_state

    with _oauth_sessions_lock:
        sess = _oauth_sessions.get(session_id)
    if not sess:
        return
    portal_base_url = sess["portal_base_url"]
    client_id = sess["client_id"]
    device_code = sess["device_code"]
    interval = sess["interval"]
    expires_in = max(60, int(sess["expires_at"] - time.time()))
    try:
        with httpx.Client(timeout=httpx.Timeout(15.0), headers={"Accept": "application/json"}) as client:
            token_data = _poll_for_token(
                client=client,
                portal_base_url=portal_base_url,
                client_id=client_id,
                device_code=device_code,
                expires_in=expires_in,
                poll_interval=interval,
            )
        now = datetime.now(timezone.utc)
        token_ttl = int(token_data.get("expires_in") or 0)
        auth_state = {
            "portal_base_url": portal_base_url,
            "inference_base_url": token_data.get("inference_base_url"),
            "client_id": client_id,
            "scope": token_data.get("scope"),
            "token_type": token_data.get("token_type", "Bearer"),
            "access_token": token_data["access_token"],
            "refresh_token": token_data.get("refresh_token"),
            "obtained_at": now.isoformat(),
            "expires_at": (
                datetime.fromtimestamp(now.timestamp() + token_ttl, tz=timezone.utc).isoformat()
                if token_ttl else None
            ),
            "expires_in": token_ttl,
        }
        full_state = refresh_nous_oauth_from_state(
            auth_state,
            min_key_ttl_seconds=300,
            timeout_seconds=15.0,
            force_refresh=False,
            force_mint=True,
        )
        from agent.credential_pool import (
            AUTH_TYPE_OAUTH,
            SOURCE_MANUAL,
            PooledCredential,
            load_pool,
        )

        pool = load_pool("nous")
        pool.add_entry(PooledCredential.from_dict("nous", {
            **full_state,
            "label": "dashboard device_code",
            "auth_type": AUTH_TYPE_OAUTH,
            "source": f"{SOURCE_MANUAL}:dashboard_device_code",
            "base_url": full_state.get("inference_base_url"),
        }))
        try:
            from hermes_cli.auth import (
                _auth_store_lock,
                _load_auth_store,
                _save_auth_store,
                _save_provider_state,
            )
            with _auth_store_lock():
                auth_store = _load_auth_store()
                _save_provider_state(auth_store, "nous", full_state)
                _save_auth_store(auth_store)
        except Exception as store_exc:
            _log.warning(
                "oauth/device: credential pool saved but auth store write failed (session=%s): %s",
                session_id,
                store_exc,
            )
        with _oauth_sessions_lock:
            sess["status"] = "approved"
        _log.info("oauth/device: nous login completed (session=%s)", session_id)
    except Exception as e:
        _log.warning("nous device-code poll failed (session=%s): %s", session_id, e)
        with _oauth_sessions_lock:
            sess["status"] = "error"
            sess["error_message"] = str(e)


def _codex_full_login_worker(session_id: str) -> None:
    try:
        import httpx

        from hermes_cli.auth import (
            CODEX_OAUTH_CLIENT_ID,
            CODEX_OAUTH_TOKEN_URL,
            DEFAULT_CODEX_BASE_URL,
        )

        issuer = "https://auth.openai.com"
        with httpx.Client(timeout=httpx.Timeout(15.0)) as client:
            resp = client.post(
                f"{issuer}/api/accounts/deviceauth/usercode",
                json={"client_id": CODEX_OAUTH_CLIENT_ID},
                headers={"Content-Type": "application/json"},
            )
        if resp.status_code != 200:
            raise RuntimeError(f"deviceauth/usercode returned {resp.status_code}")
        device_data = resp.json()
        user_code = device_data.get("user_code", "")
        device_auth_id = device_data.get("device_auth_id", "")
        poll_interval = max(3, int(device_data.get("interval", "5")))
        if not user_code or not device_auth_id:
            raise RuntimeError("device-code response missing user_code or device_auth_id")
        verification_url = f"{issuer}/codex/device"
        with _oauth_sessions_lock:
            sess = _oauth_sessions.get(session_id)
            if not sess:
                return
            sess["user_code"] = user_code
            sess["verification_url"] = verification_url
            sess["device_auth_id"] = device_auth_id
            sess["interval"] = poll_interval
            sess["expires_in"] = 15 * 60
            sess["expires_at"] = time.time() + sess["expires_in"]

        deadline = time.time() + sess["expires_in"]
        code_resp = None
        with httpx.Client(timeout=httpx.Timeout(15.0)) as client:
            while time.time() < deadline:
                time.sleep(poll_interval)
                poll = client.post(
                    f"{issuer}/api/accounts/deviceauth/token",
                    json={"device_auth_id": device_auth_id, "user_code": user_code},
                    headers={"Content-Type": "application/json"},
                )
                if poll.status_code == 200:
                    code_resp = poll.json()
                    break
                if poll.status_code in (403, 404):
                    continue
                raise RuntimeError(f"deviceauth/token poll returned {poll.status_code}")

        if code_resp is None:
            with _oauth_sessions_lock:
                sess["status"] = "expired"
                sess["error_message"] = "Device code expired before approval"
            return

        authorization_code = code_resp.get("authorization_code", "")
        code_verifier = code_resp.get("code_verifier", "")
        if not authorization_code or not code_verifier:
            raise RuntimeError("device-auth response missing authorization_code/code_verifier")
        with httpx.Client(timeout=httpx.Timeout(15.0)) as client:
            token_resp = client.post(
                CODEX_OAUTH_TOKEN_URL,
                data={
                    "grant_type": "authorization_code",
                    "code": authorization_code,
                    "redirect_uri": f"{issuer}/deviceauth/callback",
                    "client_id": CODEX_OAUTH_CLIENT_ID,
                    "code_verifier": code_verifier,
                },
                headers={"Content-Type": "application/x-www-form-urlencoded"},
            )
        if token_resp.status_code != 200:
            raise RuntimeError(f"token exchange returned {token_resp.status_code}")
        tokens = token_resp.json()
        access_token = tokens.get("access_token", "")
        refresh_token = tokens.get("refresh_token", "")
        if not access_token:
            raise RuntimeError("token exchange did not return access_token")

        import uuid as _uuid

        from agent.credential_pool import (
            AUTH_TYPE_OAUTH,
            SOURCE_MANUAL,
            PooledCredential,
            load_pool,
        )

        pool = load_pool("openai-codex")
        base_url = os.getenv("HERMES_CODEX_BASE_URL", "").strip().rstrip("/") or DEFAULT_CODEX_BASE_URL
        pool.add_entry(PooledCredential(
            provider="openai-codex",
            id=_uuid.uuid4().hex[:6],
            label="dashboard device_code",
            auth_type=AUTH_TYPE_OAUTH,
            priority=0,
            source=f"{SOURCE_MANUAL}:dashboard_device_code",
            access_token=access_token,
            refresh_token=refresh_token,
            base_url=base_url,
        ))
        with _oauth_sessions_lock:
            sess["status"] = "approved"
        _log.info("oauth/device: openai-codex login completed (session=%s)", session_id)
    except Exception as e:
        _log.warning("codex device-code worker failed (session=%s): %s", session_id, e)
        with _oauth_sessions_lock:
            s = _oauth_sessions.get(session_id)
            if s:
                s["status"] = "error"
                s["error_message"] = str(e)


def create_config_env_router(legacy_session_token: str, deps: Any) -> APIRouter:
    router = APIRouter()

    @router.get("/api/status")
    async def get_status():
        current_ver, latest_ver = deps.check_config_version()

        gateway_pid = deps.get_running_pid()
        gateway_running = gateway_pid is not None
        remote_health_body: dict | None = None

        if not gateway_running and deps._GATEWAY_HEALTH_URL:
            loop = asyncio.get_event_loop()
            alive, remote_health_body = await loop.run_in_executor(None, deps._probe_gateway_health)
            if alive:
                gateway_running = True
                if remote_health_body:
                    gateway_pid = remote_health_body.get("pid")

        gateway_state = None
        gateway_platforms: dict = {}
        gateway_exit_reason = None
        gateway_updated_at = None
        configured_gateway_platforms: set[str] | None = None
        try:
            from gateway.config import load_gateway_config

            gateway_config = load_gateway_config()
            configured_gateway_platforms = {
                platform.value for platform in gateway_config.get_connected_platforms()
            }
        except Exception:
            configured_gateway_platforms = None

        runtime = deps.read_runtime_status()
        if runtime is None and remote_health_body and remote_health_body.get("gateway_state"):
            runtime = remote_health_body

        if runtime:
            gateway_state = runtime.get("gateway_state")
            gateway_platforms = runtime.get("platforms") or {}
            if configured_gateway_platforms is not None:
                gateway_platforms = {
                    key: value
                    for key, value in gateway_platforms.items()
                    if key in configured_gateway_platforms
                }
            gateway_exit_reason = runtime.get("exit_reason")
            gateway_updated_at = runtime.get("updated_at")
            if not gateway_running:
                gateway_state = gateway_state if gateway_state in ("stopped", "startup_failed") else "stopped"
                gateway_platforms = {}
            elif gateway_running and remote_health_body is not None and gateway_state in (None, "stopped"):
                gateway_state = "running"

        if gateway_running and gateway_state is None and remote_health_body is not None:
            gateway_state = "running"

        active_sessions = 0
        try:
            from hermes_state import SessionDB

            db = SessionDB()
            try:
                sessions = db.list_sessions_rich(limit=50)
                now = time.time()
                active_sessions = sum(
                    1
                    for s in sessions
                    if s.get("ended_at") is None
                    and (now - s.get("last_active", s.get("started_at", 0))) < 300
                )
            finally:
                db.close()
        except Exception:
            pass

        return {
            "version": deps.__version__,
            "release_date": deps.__release_date__,
            "hermes_home": str(deps.get_hermes_home()),
            "config_path": str(deps.get_config_path()),
            "env_path": str(deps.get_env_path()),
            "config_version": current_ver,
            "latest_config_version": latest_ver,
            "gateway_running": gateway_running,
            "gateway_pid": gateway_pid,
            "gateway_state": gateway_state,
            "gateway_platforms": gateway_platforms,
            "gateway_exit_reason": gateway_exit_reason,
            "gateway_updated_at": gateway_updated_at,
            "active_sessions": active_sessions,
        }

    @router.get("/api/config")
    async def get_config(request: Request):
        await require_admin(request, legacy_session_token, "config:view")
        config = deps._normalize_config_for_web(deps.load_config())
        return {k: v for k, v in config.items() if not k.startswith("_")}

    @router.get("/api/config/defaults")
    async def get_defaults():
        return DEFAULT_CONFIG

    @router.get("/api/config/schema")
    async def get_schema():
        return {"fields": deps.CONFIG_SCHEMA, "category_order": deps._CATEGORY_ORDER}

    @router.get("/api/model/info")
    def get_model_info():
        try:
            cfg = deps.load_config()
            model_cfg = cfg.get("model", "")

            if isinstance(model_cfg, dict):
                model_name = model_cfg.get("default", model_cfg.get("name", ""))
                provider = model_cfg.get("provider", "")
                base_url = model_cfg.get("base_url", "")
                config_ctx = model_cfg.get("context_length")
            else:
                model_name = str(model_cfg) if model_cfg else ""
                provider = ""
                base_url = ""
                config_ctx = None

            if not model_name:
                return dict(_EMPTY_MODEL_INFO, provider=provider)

            try:
                from agent.model_metadata import get_model_context_length
                auto_ctx = get_model_context_length(
                    model=model_name,
                    base_url=base_url,
                    provider=provider,
                    config_context_length=None,
                )
            except Exception:
                auto_ctx = 0

            config_ctx_int = 0
            if isinstance(config_ctx, int) and config_ctx > 0:
                config_ctx_int = config_ctx

            effective_ctx = config_ctx_int if config_ctx_int > 0 else auto_ctx

            caps = {}
            try:
                from agent.models_dev import get_model_capabilities
                mc = get_model_capabilities(provider=provider, model=model_name)
                if mc is not None:
                    caps = {
                        "supports_tools": mc.supports_tools,
                        "supports_vision": mc.supports_vision,
                        "supports_reasoning": mc.supports_reasoning,
                        "context_window": mc.context_window,
                        "max_output_tokens": mc.max_output_tokens,
                        "model_family": mc.model_family,
                    }
            except Exception:
                pass

            return {
                "model": model_name,
                "provider": provider,
                "auto_context_length": auto_ctx,
                "config_context_length": config_ctx_int,
                "effective_context_length": effective_ctx,
                "capabilities": caps,
            }
        except Exception:
            _log.exception("GET /api/model/info failed")
            return dict(_EMPTY_MODEL_INFO)

    @router.put("/api/config")
    async def update_config(body: ConfigUpdate, request: Request):
        identity = await require_admin(request, legacy_session_token, "config:edit")
        try:
            deps.save_config(deps._denormalize_config_from_web(body.config))
            record_audit(
                action="config.update",
                resource_type="config",
                request=request,
                detail={"keys": sorted(list(body.config.keys()))[:50]},
                actor=identity,
            )
            return {"ok": True}
        except Exception:
            _log.exception("PUT /api/config failed")
            raise HTTPException(status_code=500, detail="Internal server error")

    @router.get("/api/env")
    async def get_env_vars(request: Request):
        await require_admin(request, legacy_session_token, "env:view")
        env_on_disk = deps.load_env()
        result = {}
        for var_name, info in OPTIONAL_ENV_VARS.items():
            value = env_on_disk.get(var_name)
            result[var_name] = {
                "is_set": bool(value),
                "redacted_value": deps.redact_key(value) if value else None,
                "description": info.get("description", ""),
                "url": info.get("url"),
                "category": info.get("category", ""),
                "is_password": info.get("password", False),
                "tools": info.get("tools", []),
                "advanced": info.get("advanced", False),
            }
        return result

    @router.put("/api/env")
    async def set_env_var(body: EnvVarUpdate, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:edit")
        try:
            deps.save_env_value(body.key, body.value)
            record_audit(
                action="env.set",
                resource_type="env_var",
                request=request,
                resource_id=body.key,
                detail={"key": body.key},
                actor=identity,
            )
            return {"ok": True, "key": body.key}
        except Exception:
            _log.exception("PUT /api/env failed")
            raise HTTPException(status_code=500, detail="Internal server error")

    @router.delete("/api/env")
    async def remove_env_var(body: EnvVarDelete, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:edit")
        try:
            removed = deps.remove_env_value(body.key)
            if not removed:
                raise HTTPException(status_code=404, detail=f"{body.key} not found in .env")
            record_audit(
                action="env.delete",
                resource_type="env_var",
                request=request,
                resource_id=body.key,
                detail={"key": body.key},
                actor=identity,
            )
            return {"ok": True, "key": body.key}
        except HTTPException:
            raise
        except Exception:
            _log.exception("DELETE /api/env failed")
            raise HTTPException(status_code=500, detail="Internal server error")

    @router.post("/api/env/reveal")
    async def reveal_env_var(body: EnvVarReveal, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:reveal")

        now = time.time()
        cutoff = now - _REVEAL_WINDOW_SECONDS
        _reveal_timestamps[:] = [t for t in _reveal_timestamps if t > cutoff]
        if len(_reveal_timestamps) >= _REVEAL_MAX_PER_WINDOW:
            raise HTTPException(status_code=429, detail="Too many reveal requests. Try again shortly.")
        _reveal_timestamps.append(now)

        env_on_disk = deps.load_env()
        value = env_on_disk.get(body.key)
        if value is None:
            raise HTTPException(status_code=404, detail=f"{body.key} not found in .env")

        _log.info("env/reveal: %s", body.key)
        record_audit(
            action="env.reveal",
            resource_type="env_var",
            request=request,
            resource_id=body.key,
            detail={"key": body.key},
            actor=identity,
        )
        return {"key": body.key, "value": value}

    @router.get("/api/providers/oauth")
    async def list_oauth_providers(request: Request):
        await require_admin(request, legacy_session_token, "env:view")
        providers = []
        for provider in _OAUTH_PROVIDER_CATALOG:
            status = _resolve_provider_status(provider["id"], provider.get("status_fn"))
            providers.append({
                "id": provider["id"],
                "name": provider["name"],
                "flow": provider["flow"],
                "cli_command": provider["cli_command"],
                "docs_url": provider["docs_url"],
                "status": status,
            })
        return {"providers": providers}

    @router.delete("/api/providers/oauth/{provider_id}")
    async def disconnect_oauth_provider(provider_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:edit")

        valid_ids = {provider["id"] for provider in _OAUTH_PROVIDER_CATALOG}
        if provider_id not in valid_ids:
            raise HTTPException(
                status_code=400,
                detail=f"Unknown provider: {provider_id}. Available: {', '.join(sorted(valid_ids))}",
            )

        if provider_id in ("anthropic", "claude-code"):
            try:
                from agent.anthropic_adapter import _HERMES_OAUTH_FILE
                if _HERMES_OAUTH_FILE.exists():
                    _HERMES_OAUTH_FILE.unlink()
            except Exception:
                pass
            try:
                from hermes_cli.auth import clear_provider_auth
                clear_provider_auth("anthropic")
            except Exception:
                pass
            _log.info("oauth/disconnect: %s", provider_id)
            record_audit(
                action="oauth.disconnect",
                resource_type="oauth_provider",
                request=request,
                resource_id=provider_id,
                detail={"provider_id": provider_id},
                actor=identity,
            )
            return {"ok": True, "provider": provider_id}

        try:
            from hermes_cli.auth import clear_provider_auth
            cleared = clear_provider_auth(provider_id)
            _log.info("oauth/disconnect: %s (cleared=%s)", provider_id, cleared)
            if cleared:
                record_audit(
                    action="oauth.disconnect",
                    resource_type="oauth_provider",
                    request=request,
                    resource_id=provider_id,
                    detail={"provider_id": provider_id},
                    actor=identity,
                )
            return {"ok": bool(cleared), "provider": provider_id}
        except Exception as e:
            _log.exception("disconnect %s failed", provider_id)
            raise HTTPException(status_code=500, detail=str(e))

    @router.post("/api/providers/oauth/{provider_id}/start")
    async def start_oauth_login(provider_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:edit")
        _gc_oauth_sessions()
        valid = {provider["id"] for provider in _OAUTH_PROVIDER_CATALOG}
        if provider_id not in valid:
            raise HTTPException(status_code=400, detail=f"Unknown provider {provider_id}")
        catalog_entry = next(provider for provider in _OAUTH_PROVIDER_CATALOG if provider["id"] == provider_id)
        if catalog_entry["flow"] == "external":
            raise HTTPException(
                status_code=400,
                detail=f"{provider_id} uses an external CLI; run `{catalog_entry['cli_command']}` manually",
            )
        try:
            if catalog_entry["flow"] == "pkce":
                result = _start_anthropic_pkce()
                record_audit(
                    action="oauth.start",
                    resource_type="oauth_provider",
                    request=request,
                    resource_id=provider_id,
                    detail={"flow": "pkce"},
                    actor=identity,
                )
                return result
            if catalog_entry["flow"] == "device_code":
                result = await _start_device_code_flow(provider_id)
                record_audit(
                    action="oauth.start",
                    resource_type="oauth_provider",
                    request=request,
                    resource_id=provider_id,
                    detail={"flow": "device_code"},
                    actor=identity,
                )
                return result
        except HTTPException:
            raise
        except Exception as e:
            _log.exception("oauth/start %s failed", provider_id)
            raise HTTPException(status_code=500, detail=str(e))
        raise HTTPException(status_code=400, detail="Unsupported flow")

    @router.post("/api/providers/oauth/{provider_id}/submit")
    async def submit_oauth_code(provider_id: str, body: OAuthSubmitBody, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:edit")
        if provider_id == "anthropic":
            result = await asyncio.get_event_loop().run_in_executor(
                None,
                _submit_anthropic_pkce,
                body.session_id,
                body.code,
            )
            if result.get("ok"):
                record_audit(
                    action="oauth.submit",
                    resource_type="oauth_provider",
                    request=request,
                    resource_id=provider_id,
                    detail={"flow": "pkce", "status": result.get("status")},
                    actor=identity,
                )
            return result
        raise HTTPException(status_code=400, detail=f"submit not supported for {provider_id}")

    @router.get("/api/providers/oauth/{provider_id}/poll/{session_id}")
    async def poll_oauth_session(provider_id: str, session_id: str):
        with _oauth_sessions_lock:
            sess = _oauth_sessions.get(session_id)
        if not sess:
            raise HTTPException(status_code=404, detail="Session not found or expired")
        if sess["provider"] != provider_id:
            raise HTTPException(status_code=400, detail="Provider mismatch for session")
        return {
            "session_id": session_id,
            "status": sess["status"],
            "error_message": sess.get("error_message"),
            "expires_at": sess.get("expires_at"),
        }

    @router.delete("/api/providers/oauth/sessions/{session_id}")
    async def cancel_oauth_session(session_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "env:edit")
        with _oauth_sessions_lock:
            sess = _oauth_sessions.pop(session_id, None)
        if sess is None:
            return {"ok": False, "message": "session not found"}
        record_audit(
            action="oauth.cancel",
            resource_type="oauth_session",
            request=request,
            resource_id=session_id,
            detail={"provider": sess.get("provider")},
            actor=identity,
        )
        return {"ok": True, "session_id": session_id}

    @router.get("/api/config/raw")
    async def get_config_raw(request: Request):
        await require_admin(request, legacy_session_token, "config:view")
        path = deps.get_config_path()
        if not path.exists():
            return {"yaml": ""}
        return {"yaml": path.read_text(encoding="utf-8")}

    @router.put("/api/config/raw")
    async def update_config_raw(body: RawConfigUpdate, request: Request):
        identity = await require_admin(request, legacy_session_token, "config:edit")
        try:
            parsed = yaml.safe_load(body.yaml_text)
            if not isinstance(parsed, dict):
                raise HTTPException(status_code=400, detail="YAML must be a mapping")
            deps.save_config(parsed)
            record_audit(
                action="config.raw_update",
                resource_type="config",
                request=request,
                detail={"top_level_keys": sorted(list(parsed.keys()))[:50]},
                actor=identity,
            )
            return {"ok": True}
        except yaml.YAMLError as e:
            raise HTTPException(status_code=400, detail=f"Invalid YAML: {e}")

    return router
