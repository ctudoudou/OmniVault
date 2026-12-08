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
from app.analytics.service import find_exact_duplicates, get_storage_overview
from app.core.config import settings
from app.db.models import AIProvider, FileRecord, FileTag, Job, WatchedRoot
from app.db.session import db_manager, get_db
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
    scan_cron: str | None = None
    watch_enabled: bool = False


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


# ------------------------------------------------------------------------------
# Health
# ------------------------------------------------------------------------------
@router.get("/health")
async def health():
    return {
        "status": "ok",
        "app": settings.app_name,
        "db_backend": "sqlite" if db_manager.is_sqlite else "postgres",
        "worker_paused": worker.paused,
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


@router.delete("/roots/{root_id}", status_code=204)
async def delete_root(root_id: int, db: AsyncSession = Depends(get_db)):
    root = await db.get(WatchedRoot, root_id)
    if not root:
        raise HTTPException(status_code=404, detail="Root not found")
    await db.delete(root)
    await db.commit()


@router.post("/roots/{root_id}/scan")
async def trigger_scan(root_id: int, db: AsyncSession = Depends(get_db)):
    try:
        summary = await scan_root(db, root_id)
    except ValueError as exc:
        raise HTTPException(status_code=404, detail=str(exc)) from exc
    except FileNotFoundError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    return asdict(summary)


# ------------------------------------------------------------------------------
# Search & Files
# ------------------------------------------------------------------------------
@router.get("/search")
async def search_files(
    q: str = Query(default=""),
    category: str | None = Query(default=None),
    root_id: int | None = Query(default=None),
    limit: int = Query(default=30, ge=1, le=200),
    db: AsyncSession = Depends(get_db),
):
    hits = await hybrid_search(
        db,
        query=q,
        category=category,
        root_id=root_id,
        is_sqlite=db_manager.is_sqlite,
        limit=limit,
    )
    return {"items": [asdict(h) for h in hits], "total": len(hits)}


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
