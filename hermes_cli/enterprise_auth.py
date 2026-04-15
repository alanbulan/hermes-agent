from __future__ import annotations

import hmac
import logging
import secrets
from dataclasses import dataclass, field
import threading
import time
from typing import Any, Dict, Optional

from fastapi import HTTPException, Request

from hermes_state import ALL_ENTERPRISE_PERMISSIONS, DEFAULT_ENTERPRISE_ROLES, SessionDB

log = logging.getLogger(__name__)

SESSION_TTL_SECONDS = 60 * 60 * 12
AUTH_COOKIE_NAME = "hermes_admin_session"
DEFAULT_ADMIN_USERNAME = "admin"
ROLE_VIEW_PERMISSION = "roles:view"
ROLE_EDIT_PERMISSION = "roles:edit"
TEAM_VIEW_PERMISSION = "teams:view"
TEAM_EDIT_PERMISSION = "teams:edit"
SETUP_COMPLETED_AUDIT_ACTION = "auth.setup_completed"

PUBLIC_API_PATHS: frozenset[str] = frozenset({
    "/api/status",
    "/api/config/defaults",
    "/api/config/schema",
    "/api/model/info",
    "/api/auth/status",
    "/api/auth/login",
    "/api/auth/bootstrap",
    "/api/auth/setup",
})


@dataclass
class AdminIdentity:
    user_id: str
    username: str
    role: str
    display_name: str
    session_id: Optional[str] = None
    role_slugs: list[str] = field(default_factory=list)
    permissions: set[str] = field(default_factory=set)


ROLE_PERMISSIONS: Dict[str, set[str]] = {
    slug: set(spec["permissions"])
    for slug, spec in DEFAULT_ENTERPRISE_ROLES.items()
}

_setup_lock = threading.Lock()
_first_run_setup_token: Optional[str] = None
_first_run_setup_expires_at: float = 0.0


def get_db() -> SessionDB:
    return SessionDB()


def get_request_ip(request: Request) -> Optional[str]:
    forwarded = request.headers.get("x-forwarded-for")
    if forwarded:
        return forwarded.split(",")[0].strip()
    if request.client:
        return request.client.host
    return None


def get_request_user_agent(request: Request) -> Optional[str]:
    return request.headers.get("user-agent")


def permissions_for_role(role: str) -> set[str]:
    return ROLE_PERMISSIONS.get(role, set())


def get_effective_permissions(db: SessionDB, user_id: str, fallback_role: Optional[str] = None) -> set[str]:
    permissions = set(db.get_effective_permissions_for_user(user_id))
    if not permissions and fallback_role:
        permissions = set(permissions_for_role(fallback_role))
    return permissions


def has_permission(identity: AdminIdentity, permission: str) -> bool:
    return permission in identity.permissions


def is_setup_required(db: SessionDB) -> bool:
    return db.admin_user_count() == 0


def ensure_default_roles(db: SessionDB) -> None:
    db.bootstrap_enterprise_defaults()


def ensure_default_admin(db: SessionDB) -> None:
    ensure_default_roles(db)


def _issue_setup_token() -> str:
    global _first_run_setup_token, _first_run_setup_expires_at
    with _setup_lock:
        now = time.time()
        if _first_run_setup_token and _first_run_setup_expires_at > now:
            return _first_run_setup_token
        _first_run_setup_token = secrets.token_urlsafe(24)
        _first_run_setup_expires_at = now + (60 * 15)
        return _first_run_setup_token


def consume_setup_token(token: str) -> bool:
    global _first_run_setup_token, _first_run_setup_expires_at
    if not token:
        return False
    with _setup_lock:
        now = time.time()
        if not _first_run_setup_token or _first_run_setup_expires_at <= now:
            _first_run_setup_token = None
            _first_run_setup_expires_at = 0.0
            return False
        if not hmac.compare_digest(token, _first_run_setup_token):
            return False
        _first_run_setup_token = None
        _first_run_setup_expires_at = 0.0
        return True


def build_setup_state(db: SessionDB) -> Dict[str, Any]:
    setup_required = is_setup_required(db)
    state = {
        "initialized": not setup_required,
        "setup_required": setup_required,
        "has_admin": not setup_required,
        "default_username": DEFAULT_ADMIN_USERNAME,
        "available_permissions": ALL_ENTERPRISE_PERMISSIONS,
        "available_roles": [
            {
                "slug": slug,
                "name": spec["name"],
                "permissions": spec["permissions"],
            }
            for slug, spec in DEFAULT_ENTERPRISE_ROLES.items()
        ],
    }
    if setup_required:
        state["setup_token"] = _issue_setup_token()
    return state


def record_audit(
    action: str,
    resource_type: str,
    request: Optional[Request] = None,
    resource_id: Optional[str] = None,
    detail: Optional[Dict[str, Any]] = None,
    actor: Optional[AdminIdentity] = None,
) -> None:
    try:
        db = get_db()
        try:
            db.record_audit_event(
                action=action,
                resource_type=resource_type,
                resource_id=resource_id,
                detail=detail,
                actor_user_id=actor.user_id if actor else None,
                ip_address=get_request_ip(request) if request else None,
            )
        finally:
            db.close()
    except Exception:
        log.exception("Failed to record audit event %s", action)


async def resolve_identity_from_request(request: Request, legacy_session_token: str) -> Optional[AdminIdentity]:
    token = request.cookies.get(AUTH_COOKIE_NAME)
    if not token:
        auth = request.headers.get("authorization", "")
        expected = f"Bearer {legacy_session_token}"
        if auth and hmac.compare_digest(auth.encode(), expected.encode()):
            db = get_db()
            try:
                if is_setup_required(db):
                    return None
                user = db.get_first_admin_user()
                if not user:
                    return None
                role_summary = db.get_role_summary_for_user(user["id"])
                return AdminIdentity(
                    user_id=user["id"],
                    username=user["username"],
                    role=role_summary.get("primary_role") or user["role"],
                    display_name=user.get("display_name") or user["username"],
                    session_id=None,
                    role_slugs=role_summary.get("role_slugs", []),
                    permissions=set(role_summary.get("permissions", [])),
                )
            finally:
                db.close()
        return None

    db = get_db()
    try:
        session = db.get_auth_session(token)
        if not session:
            return None
        db.touch_auth_session(token)
        role_summary = db.get_role_summary_for_user(session["user_id"])
        return AdminIdentity(
            user_id=session["user_id"],
            username=session["username"],
            role=role_summary.get("primary_role") or session["role"],
            display_name=session.get("display_name") or session["username"],
            session_id=session["id"],
            role_slugs=role_summary.get("role_slugs", []),
            permissions=set(role_summary.get("permissions", [])),
        )
    finally:
        db.close()


async def require_admin(
    request: Request,
    legacy_session_token: str,
    permission: Optional[str] = None,
) -> AdminIdentity:
    identity = await resolve_identity_from_request(request, legacy_session_token)
    if identity is None:
        raise HTTPException(status_code=401, detail="Unauthorized")
    if permission and not has_permission(identity, permission):
        raise HTTPException(status_code=403, detail="Forbidden")
    return identity
