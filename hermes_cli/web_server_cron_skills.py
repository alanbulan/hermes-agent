from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, HTTPException, Request
from pydantic import BaseModel

from hermes_cli.enterprise_auth import record_audit, require_admin

_log = logging.getLogger(__name__)


class CronJobCreate(BaseModel):
    prompt: str
    schedule: str
    name: str = ""
    deliver: str = "local"


class CronJobUpdate(BaseModel):
    updates: dict


class SkillToggle(BaseModel):
    name: str
    enabled: bool


def create_cron_skills_router(legacy_session_token: str, deps: Any) -> APIRouter:
    router = APIRouter()

    @router.get("/api/cron/jobs")
    async def list_cron_jobs(request: Request):
        await require_admin(request, legacy_session_token, "cron:view")
        from cron.jobs import list_jobs

        return list_jobs(include_disabled=True)

    @router.get("/api/cron/jobs/{job_id}")
    async def get_cron_job(job_id: str, request: Request):
        await require_admin(request, legacy_session_token, "cron:view")
        from cron.jobs import get_job

        job = get_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        return job

    @router.post("/api/cron/jobs")
    async def create_cron_job(body: CronJobCreate, request: Request):
        identity = await require_admin(request, legacy_session_token, "cron:edit")
        from cron.jobs import create_job

        try:
            job = create_job(
                prompt=body.prompt,
                schedule=body.schedule,
                name=body.name,
                deliver=body.deliver,
            )
            record_audit(
                action="cron.create",
                resource_type="cron_job",
                request=request,
                resource_id=job.get("id") if isinstance(job, dict) else None,
                detail={"name": body.name, "schedule": body.schedule, "deliver": body.deliver},
                actor=identity,
            )
            return job
        except Exception as e:
            _log.exception("POST /api/cron/jobs failed")
            raise HTTPException(status_code=400, detail=str(e))

    @router.put("/api/cron/jobs/{job_id}")
    async def update_cron_job(job_id: str, body: CronJobUpdate, request: Request):
        identity = await require_admin(request, legacy_session_token, "cron:edit")
        from cron.jobs import update_job

        job = update_job(job_id, body.updates)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        record_audit(
            action="cron.update",
            resource_type="cron_job",
            request=request,
            resource_id=job_id,
            detail={"updates": body.updates},
            actor=identity,
        )
        return job

    @router.post("/api/cron/jobs/{job_id}/pause")
    async def pause_cron_job(job_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "cron:edit")
        from cron.jobs import pause_job

        job = pause_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        record_audit(
            action="cron.pause",
            resource_type="cron_job",
            request=request,
            resource_id=job_id,
            actor=identity,
        )
        return job

    @router.post("/api/cron/jobs/{job_id}/resume")
    async def resume_cron_job(job_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "cron:edit")
        from cron.jobs import resume_job

        job = resume_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        record_audit(
            action="cron.resume",
            resource_type="cron_job",
            request=request,
            resource_id=job_id,
            actor=identity,
        )
        return job

    @router.post("/api/cron/jobs/{job_id}/trigger")
    async def trigger_cron_job(job_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "cron:edit")
        from cron.jobs import trigger_job

        job = trigger_job(job_id)
        if not job:
            raise HTTPException(status_code=404, detail="Job not found")
        record_audit(
            action="cron.trigger",
            resource_type="cron_job",
            request=request,
            resource_id=job_id,
            actor=identity,
        )
        return job

    @router.delete("/api/cron/jobs/{job_id}")
    async def delete_cron_job(job_id: str, request: Request):
        identity = await require_admin(request, legacy_session_token, "cron:edit")
        from cron.jobs import remove_job

        if not remove_job(job_id):
            raise HTTPException(status_code=404, detail="Job not found")
        record_audit(
            action="cron.delete",
            resource_type="cron_job",
            request=request,
            resource_id=job_id,
            actor=identity,
        )
        return {"ok": True}

    @router.get("/api/skills")
    async def get_skills(request: Request):
        await require_admin(request, legacy_session_token, "skills:view")
        from hermes_cli.skills_config import get_disabled_skills
        from tools.skills_tool import _find_all_skills

        config = deps.load_config()
        disabled = get_disabled_skills(config)
        skills = _find_all_skills(skip_disabled=True)
        for skill in skills:
            skill["enabled"] = skill["name"] not in disabled
        return skills

    @router.put("/api/skills/toggle")
    async def toggle_skill(body: SkillToggle, request: Request):
        identity = await require_admin(request, legacy_session_token, "skills:edit")
        from hermes_cli.skills_config import get_disabled_skills, save_disabled_skills

        config = deps.load_config()
        disabled = get_disabled_skills(config)
        if body.enabled:
            disabled.discard(body.name)
        else:
            disabled.add(body.name)
        save_disabled_skills(config, disabled)
        record_audit(
            action="skill.toggle",
            resource_type="skill",
            request=request,
            resource_id=body.name,
            detail={"enabled": body.enabled},
            actor=identity,
        )
        return {"ok": True, "name": body.name, "enabled": body.enabled}

    @router.get("/api/tools/toolsets")
    async def get_toolsets(request: Request):
        await require_admin(request, legacy_session_token, "skills:view")
        from hermes_cli.tools_config import (
            _get_effective_configurable_toolsets,
            _get_platform_tools,
            _toolset_has_keys,
        )
        from toolsets import resolve_toolset

        config = deps.load_config()
        enabled_toolsets = _get_platform_tools(
            config,
            "cli",
            include_default_mcp_servers=False,
        )
        result = []
        for name, label, desc in _get_effective_configurable_toolsets():
            try:
                tools = sorted(set(resolve_toolset(name)))
            except Exception:
                tools = []
            is_enabled = name in enabled_toolsets
            result.append({
                "name": name,
                "label": label,
                "description": desc,
                "enabled": is_enabled,
                "available": is_enabled,
                "configured": _toolset_has_keys(name, config),
                "tools": tools,
            })
        return result

    return router
