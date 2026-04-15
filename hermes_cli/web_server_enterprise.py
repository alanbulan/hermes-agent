from __future__ import annotations

from fastapi import APIRouter, HTTPException, Request, Response
from pydantic import BaseModel, Field

from hermes_cli.enterprise_auth import (
    AUTH_COOKIE_NAME,
    ROLE_EDIT_PERMISSION,
    ROLE_VIEW_PERMISSION,
    SESSION_TTL_SECONDS,
    SETUP_COMPLETED_AUDIT_ACTION,
    TEAM_EDIT_PERMISSION,
    TEAM_VIEW_PERMISSION,
    build_setup_state,
    consume_setup_token,
    ensure_default_admin,
    get_db,
    get_request_ip,
    get_request_user_agent,
    record_audit,
    require_admin,
    resolve_identity_from_request,
)
from hermes_state import ALL_ENTERPRISE_PERMISSIONS


class LoginRequest(BaseModel):
    username: str
    password: str


class SetupRequest(BaseModel):
    setup_token: str
    username: str
    password: str
    display_name: str = ""


class CreateAdminUserRequest(BaseModel):
    username: str
    password: str
    role: str = "viewer"
    display_name: str = ""


class CreateRoleRequest(BaseModel):
    name: str
    slug: str | None = None
    description: str = ""
    permissions: list[str] = Field(default_factory=list)


class AssignUserRoleRequest(BaseModel):
    role_slug: str
    set_as_primary: bool = False


class CreateTeamRequest(BaseModel):
    name: str
    slug: str | None = None
    description: str = ""


class AddTeamMemberRequest(BaseModel):
    user_id: str
    membership_role: str = "member"


class CreateApiTokenRequest(BaseModel):
    name: str
    description: str = ""
    scopes: list[str] = Field(default_factory=list)


def _serialize_identity(identity) -> dict:
    return {
        "id": identity.user_id,
        "username": identity.username,
        "role": identity.role,
        "role_slugs": list(identity.role_slugs),
        "display_name": identity.display_name,
    }


def _serialize_user(db, user: dict) -> dict:
    role_summary = db.get_role_summary_for_user(user["id"])
    return {
        "id": user["id"],
        "username": user["username"],
        "role": role_summary.get("primary_role") or user.get("role"),
        "role_slugs": role_summary.get("role_slugs", []),
        "display_name": user.get("display_name") or user["username"],
        "is_active": user.get("is_active", 1),
        "created_at": user.get("created_at"),
        "updated_at": user.get("updated_at"),
        "last_login_at": user.get("last_login_at"),
        "permissions": role_summary.get("permissions", []),
        "role_assignments": db.list_user_roles(user["id"]),
        "teams": db.list_user_team_memberships(user["id"]),
    }


def create_enterprise_router(legacy_session_token: str) -> APIRouter:
    """Build enterprise auth, setup, roles, teams, and audit routes."""
    router = APIRouter()

    @router.get("/api/auth/bootstrap")
    async def auth_bootstrap():
        db = get_db()
        try:
            ensure_default_admin(db)
            return build_setup_state(db)
        finally:
            db.close()

    @router.get("/api/auth/status")
    async def auth_status(request: Request):
        identity = await resolve_identity_from_request(request, legacy_session_token)
        db = get_db()
        try:
            setup_state = build_setup_state(db)
        finally:
            db.close()
        if identity is None:
            return {
                "authenticated": False,
                "setup_required": setup_state["setup_required"],
            }
        return {
            "authenticated": True,
            "setup_required": False,
            "user": _serialize_identity(identity),
            "permissions": sorted(identity.permissions),
        }

    @router.post("/api/auth/setup")
    async def auth_setup(body: SetupRequest, request: Request, response: Response):
        db = get_db()
        try:
            ensure_default_admin(db)
            setup_state = build_setup_state(db)
            if not setup_state["setup_required"]:
                raise HTTPException(status_code=409, detail="Initial setup has already been completed")
            if not body.username.strip():
                raise HTTPException(status_code=400, detail="Username is required")
            if len(body.password) < 8:
                raise HTTPException(status_code=400, detail="Password must be at least 8 characters")
            if not consume_setup_token(body.setup_token):
                raise HTTPException(status_code=401, detail="Invalid or expired setup token")
            user = db.create_admin_user(
                username=body.username,
                password=body.password,
                role="platform_admin",
                display_name=body.display_name or body.username,
            )
            session = db.create_auth_session(
                user_id=user["id"],
                ttl_seconds=SESSION_TTL_SECONDS,
                created_ip=get_request_ip(request),
                user_agent=get_request_user_agent(request),
            )
            db.update_admin_last_login(user["id"])
            response.set_cookie(
                key=AUTH_COOKIE_NAME,
                value=session["token"],
                httponly=True,
                samesite="lax",
                secure=False,
                max_age=SESSION_TTL_SECONDS,
                path="/",
            )
            payload = _serialize_user(db, user)
        finally:
            db.close()
        record_audit(
            action=SETUP_COMPLETED_AUDIT_ACTION,
            resource_type="admin_user",
            request=request,
            resource_id=payload["id"],
            detail={"username": payload["username"], "role": payload["role"]},
            actor=None,
        )
        return {"ok": True, "user": payload}

    @router.post("/api/auth/login")
    async def auth_login(body: LoginRequest, request: Request, response: Response):
        db = get_db()
        try:
            ensure_default_admin(db)
            setup_state = build_setup_state(db)
            if setup_state["setup_required"]:
                raise HTTPException(status_code=409, detail="Initial setup is required before login")
            user = db.authenticate_admin(body.username, body.password)
            if not user:
                record_audit(
                    action="auth.login_failed",
                    resource_type="auth_session",
                    request=request,
                    detail={"username": body.username.strip().lower()},
                    actor=None,
                )
                raise HTTPException(status_code=401, detail="Invalid username or password")
            session = db.create_auth_session(
                user_id=user["id"],
                ttl_seconds=SESSION_TTL_SECONDS,
                created_ip=get_request_ip(request),
                user_agent=get_request_user_agent(request),
            )
            db.update_admin_last_login(user["id"])
            response.set_cookie(
                key=AUTH_COOKIE_NAME,
                value=session["token"],
                httponly=True,
                samesite="lax",
                secure=False,
                max_age=SESSION_TTL_SECONDS,
                path="/",
            )
            payload = _serialize_user(db, user)
        finally:
            db.close()
        record_audit(
            action="auth.login",
            resource_type="auth_session",
            request=request,
            resource_id=session["id"],
            detail={"username": payload["username"]},
            actor=None,
        )
        return {"ok": True, "user": payload}

    @router.post("/api/auth/logout")
    async def auth_logout(request: Request, response: Response):
        identity = await require_admin(request, legacy_session_token)
        token = request.cookies.get(AUTH_COOKIE_NAME)
        db = get_db()
        try:
            if token:
                db.delete_auth_session(token)
        finally:
            db.close()
        response.delete_cookie(AUTH_COOKIE_NAME, path="/")
        record_audit(
            action="auth.logout",
            resource_type="auth_session",
            request=request,
            actor=identity,
        )
        return {"ok": True}

    @router.get("/api/admin/users")
    async def list_admin_users(request: Request):
        identity = await require_admin(request, legacy_session_token, "users:view")
        db = get_db()
        try:
            users = [_serialize_user(db, user) for user in db.list_admin_users()]
        finally:
            db.close()
        return {"items": users, "current_user_id": identity.user_id}

    @router.post("/api/admin/users")
    async def create_admin_user(request: Request, body: CreateAdminUserRequest):
        identity = await require_admin(request, legacy_session_token, "users:edit")
        db = get_db()
        try:
            try:
                user = db.create_admin_user(
                    username=body.username,
                    password=body.password,
                    role=body.role,
                    display_name=body.display_name or body.username,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            payload = _serialize_user(db, user)
        finally:
            db.close()
        record_audit(
            action="admin_user.create",
            resource_type="admin_user",
            request=request,
            resource_id=payload["id"],
            detail={
                "username": payload["username"],
                "role": payload["role"],
                "role_slugs": payload["role_slugs"],
            },
            actor=identity,
        )
        return {"ok": True, "user": payload}

    @router.get("/api/admin/roles")
    async def list_roles(request: Request):
        await require_admin(request, legacy_session_token, ROLE_VIEW_PERMISSION)
        db = get_db()
        try:
            items = db.list_roles()
        finally:
            db.close()
        return {"items": items, "available_permissions": ALL_ENTERPRISE_PERMISSIONS}

    @router.post("/api/admin/roles")
    async def create_role(request: Request, body: CreateRoleRequest):
        identity = await require_admin(request, legacy_session_token, ROLE_EDIT_PERMISSION)
        db = get_db()
        try:
            try:
                role = db.create_role(
                    name=body.name,
                    slug=body.slug,
                    description=body.description,
                    permissions=body.permissions,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        finally:
            db.close()
        record_audit(
            action="role.create",
            resource_type="role",
            request=request,
            resource_id=role["id"],
            detail={"slug": role["slug"], "permissions": role["permissions"]},
            actor=identity,
        )
        return {"ok": True, "role": role}

    @router.post("/api/admin/users/{user_id}/roles")
    async def assign_user_role(request: Request, user_id: str, body: AssignUserRoleRequest):
        identity = await require_admin(request, legacy_session_token, ROLE_EDIT_PERMISSION)
        db = get_db()
        try:
            try:
                roles = db.assign_role_to_user(user_id, body.role_slug, set_as_primary=body.set_as_primary)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            permissions = db.get_effective_permissions_for_user(user_id)
        finally:
            db.close()
        record_audit(
            action="user_role.assign",
            resource_type="user_role",
            request=request,
            resource_id=user_id,
            detail={"role_slug": body.role_slug, "set_as_primary": body.set_as_primary},
            actor=identity,
        )
        return {"ok": True, "roles": roles, "permissions": permissions}

    @router.delete("/api/admin/users/{user_id}/roles/{role_slug}")
    async def remove_user_role(request: Request, user_id: str, role_slug: str):
        identity = await require_admin(request, legacy_session_token, ROLE_EDIT_PERMISSION)
        db = get_db()
        try:
            try:
                removed = db.remove_role_from_user(user_id, role_slug)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
            if not removed:
                raise HTTPException(status_code=404, detail="Role assignment not found")
            roles = db.list_user_roles(user_id)
            permissions = db.get_effective_permissions_for_user(user_id)
        finally:
            db.close()
        record_audit(
            action="user_role.remove",
            resource_type="user_role",
            request=request,
            resource_id=user_id,
            detail={"role_slug": role_slug},
            actor=identity,
        )
        return {"ok": True, "roles": roles, "permissions": permissions}

    @router.get("/api/admin/teams")
    async def list_teams(request: Request):
        await require_admin(request, legacy_session_token, TEAM_VIEW_PERMISSION)
        db = get_db()
        try:
            items = db.list_teams()
            available_roles = db.list_roles()
            available_users = db.list_admin_users()
        finally:
            db.close()
        return {
            "items": items,
            "available_roles": available_roles,
            "available_users": available_users,
        }

    @router.get("/api/admin/api-tokens")
    async def list_api_tokens(request: Request):
        await require_admin(request, legacy_session_token, "users:view")
        db = get_db()
        try:
            items = db.list_api_tokens()
        finally:
            db.close()
        return {"items": items}

    @router.post("/api/admin/api-tokens")
    async def create_api_token(request: Request, body: CreateApiTokenRequest):
        identity = await require_admin(request, legacy_session_token, "users:edit")
        db = get_db()
        try:
            try:
                token = db.create_api_token(
                    name=body.name,
                    description=body.description,
                    scopes=body.scopes,
                    created_by_user_id=identity.user_id,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        finally:
            db.close()
        record_audit(
            action="api_token.create",
            resource_type="api_token",
            request=request,
            resource_id=token["id"],
            detail={"name": token["name"], "scopes": token["scopes"]},
            actor=identity,
        )
        return {"ok": True, "token": token}

    @router.delete("/api/admin/api-tokens/{token_id}")
    async def revoke_api_token(request: Request, token_id: str):
        identity = await require_admin(request, legacy_session_token, "users:edit")
        db = get_db()
        try:
            revoked = db.revoke_api_token(token_id)
            if not revoked:
                raise HTTPException(status_code=404, detail="API token not found")
        finally:
            db.close()
        record_audit(
            action="api_token.revoke",
            resource_type="api_token",
            request=request,
            resource_id=token_id,
            actor=identity,
        )
        return {"ok": True}

    @router.post("/api/admin/teams")
    async def create_team(request: Request, body: CreateTeamRequest):
        identity = await require_admin(request, legacy_session_token, TEAM_EDIT_PERMISSION)
        db = get_db()
        try:
            try:
                team = db.create_team(
                    name=body.name,
                    slug=body.slug,
                    description=body.description,
                )
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        finally:
            db.close()
        record_audit(
            action="team.create",
            resource_type="team",
            request=request,
            resource_id=team["id"],
            detail={"slug": team["slug"]},
            actor=identity,
        )
        return {"ok": True, "team": team}

    @router.post("/api/admin/teams/{team_id}/members")
    async def add_team_member(request: Request, team_id: str, body: AddTeamMemberRequest):
        identity = await require_admin(request, legacy_session_token, TEAM_EDIT_PERMISSION)
        db = get_db()
        try:
            try:
                members = db.add_team_member(team_id, body.user_id, body.membership_role)
            except ValueError as exc:
                raise HTTPException(status_code=400, detail=str(exc)) from exc
        finally:
            db.close()
        record_audit(
            action="team_member.add",
            resource_type="team_member",
            request=request,
            resource_id=team_id,
            detail={"user_id": body.user_id, "membership_role": body.membership_role},
            actor=identity,
        )
        return {"ok": True, "members": members}

    @router.delete("/api/admin/teams/{team_id}/members/{user_id}")
    async def remove_team_member(request: Request, team_id: str, user_id: str):
        identity = await require_admin(request, legacy_session_token, TEAM_EDIT_PERMISSION)
        db = get_db()
        try:
            removed = db.remove_team_member(team_id, user_id)
            if not removed:
                raise HTTPException(status_code=404, detail="Team membership not found")
            members = db.list_team_members(team_id)
        finally:
            db.close()
        record_audit(
            action="team_member.remove",
            resource_type="team_member",
            request=request,
            resource_id=team_id,
            detail={"user_id": user_id},
            actor=identity,
        )
        return {"ok": True, "members": members}

    @router.get("/api/audit/events")
    async def list_audit_events(request: Request, limit: int = 100):
        await require_admin(request, legacy_session_token, "audit:view")
        db = get_db()
        try:
            items = db.list_audit_events(limit=min(max(limit, 1), 200))
        finally:
            db.close()
        return {"items": items}

    return router
