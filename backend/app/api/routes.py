from __future__ import annotations

import asyncio
import json
from dataclasses import asdict
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import FileResponse, StreamingResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.ai.router import test_provider_connection
from app.analytics.service import (
    find_exact_duplicates,
    find_visual_duplicates,
    get_media_optimization_report,
    get_storage_overview,
    probe_large_videos,
)
from app.core.automation import (
    AutomationPolicy,
    get_automation_policy,
    is_within_run_window,
    save_automation_policy,
)
from app.core.config import settings
from app.db.models import (
    AIProvider,
    FileAnalysis,
    FileRecord,
    FileTag,
    Job,
    OrganizePlan,
    WatchedRoot,
)
from app.db.session import db_manager, get_db
from app.organizer.engine import execute_plan, generate_organize_plan, rollback_plan
from app.queue.worker import worker
from app.scanner.scanner import scan_root
from app.search.hybrid import hybrid_search

router = APIRouter(prefix="/api")


# ------------------------------------------------------------------------------
# Schemas
# ------------------------------------------------------------------------------
class RootCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    path: str = Field(..., min_length=1, max_length=1024)
    access_mode: Literal["ro", "rw"] = "ro"
    privacy_policy: Literal["local_only", "local_preferred", "cloud_preferred"] = "local_only"
    scan_cron: str | None = "manual"
    watch_enabled: bool = False


class RootUpdate(BaseModel):
    access_mode: Literal["ro", "rw"] | None = None
    privacy_policy: Literal["local_only", "local_preferred", "cloud_preferred"] | None = None
    scan_cron: str | None = None
    watch_enabled: bool | None = None


class ProviderCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=120)
    base_url: str = Field(..., min_length=1, max_length=512)
    api_key: str = ""
    vlm_model: str | None = None
    llm_model: str | None = None
    embedding_model: str | None = None
    asr_model: str | None = None
    is_local: bool = True
    max_concurrency: int = Field(default=2, ge=1, le=32)
    enabled: bool = True


class OrganizePlanCreate(BaseModel):
    root_id: int
    strategy: Literal[
        "junk_and_cache_cleanup",
        "priority_dedup_quarantine",
        "collection_safe_organize",
        "by_category_date",
        "by_ai_category",
        "dedup_quarantine",
    ] = "junk_and_cache_cleanup"
    target_base_dir: str | None = None
    title: str | None = None
    max_actions: int = Field(default=500, ge=1, le=5000)
    exclude_prefixes: list[str] | None = None


class ReanalyzeBatchRequest(BaseModel):
    category: str | None = Field(default=None, max_length=32)
    ai_category: str | None = Field(default=None, max_length=128)
    root_id: int | None = None


# ------------------------------------------------------------------------------
# Health
# ------------------------------------------------------------------------------
@router.get("/health")
async def health(db: AsyncSession = Depends(get_db)):
    policy = await get_automation_policy(db)
    return {
        "status": "ok",
        "app": settings.app_name,
        "db_backend": "sqlite" if db_manager.is_sqlite else "postgres",
        "worker_paused": worker.paused,
        "within_run_window": is_within_run_window(policy),
        "quiet_hours_enabled": policy.quiet_hours_enabled,
        "scanning_count": len(worker.scanning_roots),
    }


@router.get("/settings/automation")
async def read_automation_settings(db: AsyncSession = Depends(get_db)):
    policy = await get_automation_policy(db)
    return {
        **policy.model_dump(),
        "within_run_window": is_within_run_window(policy),
    }


@router.put("/settings/automation")
async def update_automation_settings(
    payload: AutomationPolicy, db: AsyncSession = Depends(get_db)
):
    saved = await save_automation_policy(db, payload)
    return {
        **saved.model_dump(),
        "within_run_window": is_within_run_window(saved),
    }


# ------------------------------------------------------------------------------
# Safe Directory Browser (for visual NAS path selection)
# ------------------------------------------------------------------------------
SYSTEM_DIR_NAMES = {"appdata", "domains", "isos", "system", "Database", "TimeMachine", "TempCache"}


@router.get("/fs/browse")
async def browse_directories(path: str = Query(default="/data")):
    base_root = Path("/data").resolve()
    raw = Path(path).resolve()

    # Keep browsing safely inside /data if /data exists (in local dev/tests allow existing dir)
    if base_root.is_dir():
        try:
            raw.relative_to(base_root)
        except ValueError:
            raw = base_root
    if not raw.is_dir():
        raise HTTPException(status_code=400, detail=f"Directory not found: {raw}")

    entries = []
    try:
        for child in sorted(raw.iterdir(), key=lambda p: p.name.lower()):
            if child.name.startswith("."):
                continue
            try:
                if not child.is_dir():
                    continue
            except OSError:
                continue
            entries.append(
                {
                    "name": child.name,
                    "path": str(child),
                    "is_system": child.name in SYSTEM_DIR_NAMES,
                }
            )
    except OSError as exc:
        raise HTTPException(status_code=403, detail=str(exc)) from exc

    # Build breadcrumbs relative to /data (or /)
    breadcrumbs = []
    anchor = base_root if base_root.is_dir() else Path("/")
    try:
        rel = raw.relative_to(anchor)
        breadcrumbs.append({"name": anchor.name or "/", "path": str(anchor)})
        acc = anchor
        for part in rel.parts:
            acc = acc / part
            breadcrumbs.append({"name": part, "path": str(acc)})
    except ValueError:
        breadcrumbs.append({"name": raw.name or str(raw), "path": str(raw)})

    parent_path = str(raw.parent) if raw != anchor and raw.parent != raw else None
    return {
        "current_path": str(raw),
        "parent_path": parent_path,
        "breadcrumbs": breadcrumbs,
        "directories": entries[:200],
    }


# ------------------------------------------------------------------------------
# Watched Roots & Scanning
# ------------------------------------------------------------------------------
@router.get("/roots")
async def list_roots(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(WatchedRoot).order_by(WatchedRoot.id.asc()))).scalars().all()
    return [
        {
            "id": r.id,
            "name": r.name,
            "path": r.path,
            "access_mode": r.access_mode,
            "privacy_policy": r.privacy_policy,
            "scan_cron": r.scan_cron,
            "watch_enabled": r.watch_enabled,
            "last_scanned_at": r.last_scanned_at,
            "is_scanning": r.id in worker.scanning_roots,
            "last_scan_summary": worker.last_scan_summaries.get(r.id),
        }
        for r in rows
    ]


@router.post("/roots", status_code=201)
async def create_root(payload: RootCreate, db: AsyncSession = Depends(get_db)):
    if not Path(payload.path).is_dir():
        raise HTTPException(status_code=400, detail=f"Directory does not exist: {payload.path}")
    root = WatchedRoot(**payload.model_dump())
    db.add(root)
    try:
        await db.commit()
        await db.refresh(root)
    except Exception as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail=f"Root already exists: {exc}") from exc
    return {"id": root.id, "name": root.name, "path": root.path}


@router.patch("/roots/{root_id}")
async def update_root(root_id: int, payload: RootUpdate, db: AsyncSession = Depends(get_db)):
    root = await db.get(WatchedRoot, root_id)
    if not root:
        raise HTTPException(status_code=404, detail="Root not found")
    for field, val in payload.model_dump(exclude_unset=True).items():
        setattr(root, field, val)
    await db.commit()
    await db.refresh(root)
    return {
        "id": root.id,
        "name": root.name,
        "access_mode": root.access_mode,
        "privacy_policy": root.privacy_policy,
        "scan_cron": root.scan_cron,
    }


@router.delete("/roots/{root_id}", status_code=204)
async def delete_root(root_id: int, db: AsyncSession = Depends(get_db)):
    root = await db.get(WatchedRoot, root_id)
    if not root:
        raise HTTPException(status_code=404, detail="Root not found")
    await db.delete(root)
    await db.commit()


@router.post("/roots/{root_id}/scan")
async def trigger_scan(
    root_id: int,
    sync: bool = Query(default=False),
    db: AsyncSession = Depends(get_db),
):
    root = await db.get(WatchedRoot, root_id)
    if not root:
        raise HTTPException(status_code=404, detail=f"WatchedRoot {root_id} not found")
    if not Path(root.path).is_dir():
        raise HTTPException(status_code=400, detail=f"Root directory does not exist: {root.path}")

    if sync:
        summary = await scan_root(db, root_id)
        return asdict(summary)

    started = worker.start_background_scan(root_id)
    return {
        "status": "scanning",
        "root_id": root_id,
        "already_running": not started,
        "message": "后台扫描已启动，可随时关闭网页。",
    }


# ------------------------------------------------------------------------------
# Search & Files
# ------------------------------------------------------------------------------
@router.get("/search")
async def search_files(
    q: str = Query(default=""),
    category: str | None = Query(default=None),
    root_id: int | None = Query(default=None),
    limit: int = Query(default=48, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
):
    hits, total = await hybrid_search(
        db,
        query=q,
        category=category,
        root_id=root_id,
        is_sqlite=db_manager.is_sqlite,
        limit=limit,
        offset=offset,
    )
    return {"items": [asdict(h) for h in hits], "total": total, "limit": limit, "offset": offset}


@router.post("/files/reanalyze-batch")
async def reanalyze_files_batch(
    payload: ReanalyzeBatchRequest,
    db: AsyncSession = Depends(get_db),
):
    stmt = select(FileRecord).where(FileRecord.is_deleted.is_(False))
    if payload.category:
        stmt = stmt.where(FileRecord.category == payload.category)
    if payload.root_id is not None:
        stmt = stmt.where(FileRecord.root_id == payload.root_id)
    if payload.ai_category:
        stmt = stmt.join(FileAnalysis, FileAnalysis.file_id == FileRecord.id).where(
            FileAnalysis.ai_category == payload.ai_category
        )

    files = (await db.execute(stmt)).scalars().all()
    if not files:
        return {"matched": 0, "queued": 0}

    file_ids = [f.id for f in files]
    active_job_ids = set(
        (
            await db.execute(
                select(Job.file_id).where(
                    Job.file_id.in_(file_ids),
                    Job.status.in_(("queued", "running")),
                )
            )
        )
        .scalars()
        .all()
    )

    queued = 0
    for f in files:
        f.status = "pending"
        f.last_error = None
        if f.id not in active_job_ids:
            db.add(
                Job(
                    job_type="reanalyze",
                    file_id=f.id,
                    root_id=f.root_id,
                    priority=5,
                    status="queued",
                )
            )
            queued += 1

    await db.commit()
    return {"matched": len(files), "queued": queued}


@router.get("/files/{file_id}")
async def get_file_detail(file_id: int, db: AsyncSession = Depends(get_db)):
    stmt = (
        select(FileRecord)
        .options(
            selectinload(FileRecord.analysis),
            selectinload(FileRecord.file_tags).selectinload(FileTag.tag),
        )
        .where(FileRecord.id == file_id)
    )
    f = (await db.execute(stmt)).scalar_one_or_none()
    if not f:
        raise HTTPException(status_code=404, detail="File not found")
    return {
        "id": f.id,
        "root_id": f.root_id,
        "filename": f.filename,
        "rel_path": f.rel_path,
        "ext": f.ext,
        "mime_type": f.mime_type,
        "category": f.category,
        "size": f.size,
        "status": f.status,
        "fast_hash": f.fast_hash,
        "phash": f.phash,
        "has_thumb": bool(f.thumb_path),
        "last_error": f.last_error,
        "tags": [ft.tag.name for ft in f.file_tags if ft.tag],
        "analysis": (
            {
                "summary": f.analysis.summary,
                "ocr_text": f.analysis.ocr_text,
                "extracted_text": (f.analysis.extracted_text or "")[:4000],
                "ai_category": f.analysis.ai_category,
                "suggested_name": f.analysis.suggested_name,
                "metadata": f.analysis.metadata_json,
                "model_used": f.analysis.model_used,
                "analyzed_at": f.analysis.analyzed_at,
            }
            if f.analysis
            else None
        ),
    }


@router.get("/files/{file_id}/thumb")
async def get_file_thumb(file_id: int, db: AsyncSession = Depends(get_db)):
    f = await db.get(FileRecord, file_id)
    if not f or not f.thumb_path or not Path(f.thumb_path).is_file():
        raise HTTPException(status_code=404, detail="Thumbnail not found")
    return FileResponse(f.thumb_path, media_type="image/webp")


@router.post("/files/{file_id}/reanalyze")
async def reanalyze_file(file_id: int, db: AsyncSession = Depends(get_db)):
    f = await db.get(FileRecord, file_id)
    if not f or f.is_deleted:
        raise HTTPException(status_code=404, detail="File not found")

    existing_job = (
        await db.execute(
            select(Job).where(
                Job.file_id == f.id,
                Job.status.in_(("queued", "running")),
            )
        )
    ).scalar_one_or_none()

    f.status = "pending"
    f.last_error = None
    if existing_job is None:
        db.add(
            Job(
                job_type="reanalyze",
                file_id=f.id,
                root_id=f.root_id,
                priority=10,
                status="queued",
            )
        )
    await db.commit()
    return {"status": "queued", "file_id": f.id}


# ------------------------------------------------------------------------------
# Analytics & Duplicates
# ------------------------------------------------------------------------------
@router.get("/analytics/overview")
async def analytics_overview(db: AsyncSession = Depends(get_db)):
    return await get_storage_overview(db)


@router.get("/analytics/duplicates")
async def analytics_duplicates(
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    groups = await find_exact_duplicates(db, limit=limit)
    return {"groups": groups, "total_groups": len(groups)}


@router.get("/analytics/visual-duplicates")
async def analytics_visual_duplicates(
    max_distance: int = Query(default=5, ge=0, le=12),
    limit: int = Query(default=40, ge=1, le=100),
    db: AsyncSession = Depends(get_db),
):
    clusters = await find_visual_duplicates(db, max_distance=max_distance, limit=limit)
    return {"clusters": clusters, "total_clusters": len(clusters)}


@router.get("/analytics/media-optimization")
async def analytics_media_optimization(db: AsyncSession = Depends(get_db)):
    return await get_media_optimization_report(db)


@router.post("/analytics/media-optimization/probe")
async def analytics_probe_videos(
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    return await probe_large_videos(db, limit=limit)


# ------------------------------------------------------------------------------
# Safe Organizer Engine (Plan -> Preview -> Execute -> Rollback)
# ------------------------------------------------------------------------------
@router.get("/organize/plans")
async def list_organize_plans(db: AsyncSession = Depends(get_db)):
    plans = (
        await db.execute(
            select(OrganizePlan)
            .options(selectinload(OrganizePlan.actions))
            .order_by(OrganizePlan.id.desc())
            .limit(30)
        )
    ).scalars().all()
    return [
        {
            "id": p.id,
            "title": p.title,
            "status": p.status,
            "total_actions": len(p.actions),
            "completed_actions": sum(1 for a in p.actions if a.status == "completed"),
            "total_bytes": sum(a.expected_size for a in p.actions),
            "created_at": p.created_at,
            "executed_at": p.executed_at,
        }
        for p in plans
    ]


@router.post("/organize/plans/generate", status_code=201)
async def create_organize_plan(payload: OrganizePlanCreate, db: AsyncSession = Depends(get_db)):
    try:
        plan = await generate_organize_plan(
            db,
            root_id=payload.root_id,
            strategy=payload.strategy,
            target_base_dir=payload.target_base_dir,
            title=payload.title,
            max_actions=payload.max_actions,
            exclude_prefixes=payload.exclude_prefixes,
        )
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    return {"id": plan.id, "title": plan.title, "status": plan.status}


@router.get("/organize/plans/{plan_id}")
async def get_organize_plan(plan_id: int, db: AsyncSession = Depends(get_db)):
    plan = (
        await db.execute(
            select(OrganizePlan)
            .options(selectinload(OrganizePlan.actions))
            .where(OrganizePlan.id == plan_id)
        )
    ).scalar_one_or_none()
    if not plan:
        raise HTTPException(status_code=404, detail="Plan not found")
    return {
        "id": plan.id,
        "title": plan.title,
        "status": plan.status,
        "created_at": plan.created_at,
        "executed_at": plan.executed_at,
        "actions": [
            {
                "id": a.id,
                "action_type": a.action_type,
                "src_path": a.src_path,
                "dst_path": a.dst_path,
                "expected_size": a.expected_size,
                "status": a.status,
                "undo_payload": a.undo_payload,
            }
            for a in plan.actions
        ],
    }


@router.post("/organize/plans/{plan_id}/execute")
async def run_organize_plan(plan_id: int, db: AsyncSession = Depends(get_db)):
    try:
        return await execute_plan(db, plan_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except RuntimeError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.post("/organize/plans/{plan_id}/rollback")
async def undo_organize_plan(plan_id: int, db: AsyncSession = Depends(get_db)):
    try:
        return await rollback_plan(db, plan_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc


@router.delete("/organize/plans/{plan_id}", status_code=204)
async def delete_organize_plan(plan_id: int, db: AsyncSession = Depends(get_db)):
    plan = await db.get(OrganizePlan, plan_id)
    if not plan:
        raise HTTPException(status_code=404, detail="Plan not found")
    await db.delete(plan)
    await db.commit()


# ------------------------------------------------------------------------------
# AI Providers (DGX Spark & Cloud)
# ------------------------------------------------------------------------------
@router.get("/providers")
async def list_providers(db: AsyncSession = Depends(get_db)):
    rows = (await db.execute(select(AIProvider).order_by(AIProvider.id.asc()))).scalars().all()
    return [
        {
            "id": p.id,
            "name": p.name,
            "base_url": p.base_url,
            "has_api_key": bool(p.api_key),
            "vlm_model": p.vlm_model,
            "llm_model": p.llm_model,
            "embedding_model": p.embedding_model,
            "asr_model": p.asr_model,
            "is_local": p.is_local,
            "max_concurrency": p.max_concurrency,
            "enabled": p.enabled,
        }
        for p in rows
    ]


@router.post("/providers", status_code=201)
async def create_provider(payload: ProviderCreate, db: AsyncSession = Depends(get_db)):
    provider = AIProvider(**payload.model_dump())
    db.add(provider)
    try:
        await db.commit()
        await db.refresh(provider)
    except Exception as exc:
        await db.rollback()
        raise HTTPException(status_code=409, detail=f"Provider already exists: {exc}") from exc
    return {"id": provider.id, "name": provider.name}


@router.delete("/providers/{provider_id}", status_code=204)
async def delete_provider(provider_id: int, db: AsyncSession = Depends(get_db)):
    p = await db.get(AIProvider, provider_id)
    if not p:
        raise HTTPException(status_code=404, detail="Provider not found")
    await db.delete(p)
    await db.commit()


@router.post("/providers/{provider_id}/test")
async def test_provider(provider_id: int, db: AsyncSession = Depends(get_db)):
    p = await db.get(AIProvider, provider_id)
    if not p:
        raise HTTPException(status_code=404, detail="Provider not found")
    return await test_provider_connection(p)


# ------------------------------------------------------------------------------
# Jobs & Worker Control + Live SSE
# ------------------------------------------------------------------------------
@router.get("/jobs")
async def list_jobs(
    limit: int = Query(default=50, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    rows = (
        await db.execute(select(Job).order_by(Job.id.desc()).limit(limit))
    ).scalars().all()
    return {
        "worker_paused": worker.paused,
        "items": [
            {
                "id": j.id,
                "job_type": j.job_type,
                "file_id": j.file_id,
                "root_id": j.root_id,
                "priority": j.priority,
                "status": j.status,
                "attempts": j.attempts,
                "last_error": j.last_error,
                "updated_at": j.updated_at,
            }
            for j in rows
        ],
    }


@router.post("/jobs/pause")
async def pause_worker():
    worker.paused = True
    return {"worker_paused": True}


@router.post("/jobs/resume")
async def resume_worker():
    worker.paused = False
    return {"worker_paused": False}


@router.get("/events")
async def stream_events():
    """Server-Sent Events stream for real-time dashboard & queue progress."""
    async def _gen():
        while True:
            if db_manager.session_factory is not None:
                async with db_manager.session_factory() as session:
                    overview = await get_storage_overview(session)
                    payload = {
                        "total_files": overview["total_files"],
                        "total_bytes": overview["total_bytes"],
                        "by_status": overview["by_status"],
                        "jobs": overview["jobs"],
                        "worker_paused": worker.paused,
                    }
                    yield f"data: {json.dumps(payload)}\n\n"
            await asyncio.sleep(3)

    return StreamingResponse(_gen(), media_type="text/event-stream")
