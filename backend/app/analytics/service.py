from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.db.models import FileAnalysis, FileRecord, Job, WatchedRoot


async def get_storage_overview(session: AsyncSession) -> dict[str, Any]:
    total_files, total_bytes = (
        await session.execute(
            select(
                func.count(FileRecord.id),
                func.coalesce(func.sum(FileRecord.size), 0),
            ).where(FileRecord.is_deleted.is_(False))
        )
    ).one()

    by_category_rows = (
        await session.execute(
            select(
                FileRecord.category,
                func.count(FileRecord.id),
                func.coalesce(func.sum(FileRecord.size), 0),
            )
            .where(FileRecord.is_deleted.is_(False))
            .group_by(FileRecord.category)
            .order_by(func.coalesce(func.sum(FileRecord.size), 0).desc())
        )
    ).all()

    by_status_rows = (
        await session.execute(
            select(FileRecord.status, func.count(FileRecord.id))
            .where(FileRecord.is_deleted.is_(False))
            .group_by(FileRecord.status)
        )
    ).all()

    by_root_rows = (
        await session.execute(
            select(
                WatchedRoot.id,
                WatchedRoot.name,
                WatchedRoot.path,
                WatchedRoot.privacy_policy,
                func.count(FileRecord.id),
                func.coalesce(func.sum(FileRecord.size), 0),
            )
            .outerjoin(
                FileRecord,
                (FileRecord.root_id == WatchedRoot.id) & (FileRecord.is_deleted.is_(False)),
            )
            .group_by(WatchedRoot.id)
        )
    ).all()

    largest_rows = (
        await session.execute(
            select(FileRecord)
            .where(FileRecord.is_deleted.is_(False))
            .order_by(FileRecord.size.desc())
            .limit(10)
        )
    ).scalars().all()

    job_counts_rows = (
        await session.execute(select(Job.status, func.count(Job.id)).group_by(Job.status))
    ).all()

    return {
        "total_files": int(total_files or 0),
        "total_bytes": int(total_bytes or 0),
        "by_category": [
            {"category": cat, "count": int(cnt), "bytes": int(sz)}
            for cat, cnt, sz in by_category_rows
        ],
        "by_status": {status: int(cnt) for status, cnt in by_status_rows},
        "by_root": [
            {
                "root_id": rid,
                "name": name,
                "path": path,
                "privacy_policy": policy,
                "count": int(cnt),
                "bytes": int(sz),
            }
            for rid, name, path, policy, cnt, sz in by_root_rows
        ],
        "largest_files": [
            {
                "id": f.id,
                "filename": f.filename,
                "rel_path": f.rel_path,
                "category": f.category,
                "size": f.size,
            }
            for f in largest_rows
        ],
        "jobs": {status: int(cnt) for status, cnt in job_counts_rows},
    }


async def find_exact_duplicates(session: AsyncSession, limit: int = 50) -> list[dict[str, Any]]:
    """Find candidate exact duplicate groups by (size > 0, fast_hash)."""
    dup_keys = (
        await session.execute(
            select(FileRecord.size, FileRecord.fast_hash, func.count(FileRecord.id))
            .where(
                FileRecord.is_deleted.is_(False),
                FileRecord.size > 0,
                FileRecord.fast_hash.is_not(None),
            )
            .group_by(FileRecord.size, FileRecord.fast_hash)
            .having(func.count(FileRecord.id) > 1)
            .order_by((FileRecord.size * (func.count(FileRecord.id) - 1)).desc())
            .limit(limit)
        )
    ).all()

    groups: list[dict[str, Any]] = []
    for size, fhash, cnt in dup_keys:
        members = (
            await session.execute(
                select(FileRecord).where(
                    FileRecord.is_deleted.is_(False),
                    FileRecord.size == size,
                    FileRecord.fast_hash == fhash,
                )
            )
        ).scalars().all()
        groups.append(
            {
                "fast_hash": fhash,
                "size": int(size),
                "count": int(cnt),
                "reclaimable_bytes": int(size) * (int(cnt) - 1),
                "files": [
                    {
                        "id": m.id,
                        "root_id": m.root_id,
                        "filename": m.filename,
                        "rel_path": m.rel_path,
                    }
                    for m in members
                ],
            }
        )
    return groups


def _hamming_hex(h1: str, h2: str) -> int:
    try:
        return (int(h1, 16) ^ int(h2, 16)).bit_count()
    except ValueError:
        return 64


async def find_visual_duplicates(
    session: AsyncSession,
    max_distance: int = 8,
    limit: int = 40,
) -> list[dict[str, Any]]:
    """Cluster visually similar images/videos using 64-bit dHash Hamming distance."""
    rows = (
        await session.execute(
            select(FileRecord)
            .options(selectinload(FileRecord.analysis))
            .where(
                FileRecord.is_deleted.is_(False),
                FileRecord.phash.is_not(None),
                FileRecord.category.in_(("image", "video")),
            )
            .order_by(FileRecord.size.desc())
            .limit(2000)
        )
    ).scalars().all()

    visited: set[int] = set()
    clusters: list[dict[str, Any]] = []

    for idx, anchor in enumerate(rows):
        if anchor.id in visited or not anchor.phash:
            continue
        group = [anchor]
        for other in rows[idx + 1 :]:
            if other.id in visited or not other.phash:
                continue
            if _hamming_hex(anchor.phash, other.phash) <= max_distance:
                group.append(other)

        if len(group) > 1:
            for item in group:
                visited.add(item.id)
            # Sort best quality first (highest pixel area, then largest file size)
            def _quality_key(f: FileRecord) -> tuple[int, int]:
                meta = (f.analysis.metadata_json or {}) if f.analysis else {}
                pixels = int(meta.get("width") or 0) * int(meta.get("height") or 0)
                return (pixels, f.size)

            group.sort(key=_quality_key, reverse=True)
            reclaimable = sum(m.size for m in group[1:])
            clusters.append(
                {
                    "anchor_phash": anchor.phash,
                    "count": len(group),
                    "reclaimable_bytes": reclaimable,
                    "files": [
                        {
                            "id": m.id,
                            "filename": m.filename,
                            "rel_path": m.rel_path,
                            "category": m.category,
                            "size": m.size,
                            "has_thumb": bool(m.thumb_path),
                            "width": (m.analysis.metadata_json or {}).get("width") if m.analysis else None,
                            "height": (m.analysis.metadata_json or {}).get("height") if m.analysis else None,
                            "recommended_keep": i == 0,
                        }
                        for i, m in enumerate(group)
                    ],
                }
            )
            if len(clusters) >= limit:
                break

    clusters.sort(key=lambda c: c["reclaimable_bytes"], reverse=True)
    return clusters


async def get_media_optimization_report(session: AsyncSession) -> dict[str, Any]:
    """Identify images & videos that can reclaim significant space via modern codecs."""
    rows = (
        await session.execute(
            select(FileRecord)
            .options(selectinload(FileRecord.analysis))
            .where(
                FileRecord.is_deleted.is_(False),
                FileRecord.category.in_(("image", "video")),
            )
            .order_by(FileRecord.size.desc())
            .limit(1000)
        )
    ).scalars().all()

    video_candidates: list[dict[str, Any]] = []
    image_candidates: list[dict[str, Any]] = []

    legacy_video_codecs = {"h264", "mpeg4", "mpeg2video", "mjpeg", "prores", "vp8", "wmv3", None}

    for f in rows:
        meta = (f.analysis.metadata_json or {}) if f.analysis else {}
        if f.category == "video":
            codec = (meta.get("video_codec") or "").lower() or None
            # Large video (> 200MB) using legacy codec or high bitrate
            if f.size >= 200 * 1024 * 1024 and codec in legacy_video_codecs:
                est_savings = int(f.size * 0.45)
                video_candidates.append(
                    {
                        "id": f.id,
                        "filename": f.filename,
                        "rel_path": f.rel_path,
                        "size": f.size,
                        "codec": codec or "unknown",
                        "width": meta.get("width"),
                        "height": meta.get("height"),
                        "duration_sec": meta.get("duration_sec"),
                        "suggestion": "建议转码为 H.265 (HEVC) / AV1（预计节省 ~45% 空间）",
                        "estimated_savings": est_savings,
                    }
                )
        elif f.category == "image":
            # Large uncompressed/heavy images (> 4MB PNG/BMP/TIFF or > 8MB JPEG)
            is_heavy = (f.ext in (".png", ".bmp", ".tiff", ".tif") and f.size >= 4 * 1024 * 1024) or (
                f.ext in (".jpg", ".jpeg") and f.size >= 8 * 1024 * 1024
            )
            if is_heavy:
                ratio = 0.60 if f.ext in (".png", ".bmp", ".tiff", ".tif") else 0.35
                image_candidates.append(
                    {
                        "id": f.id,
                        "filename": f.filename,
                        "rel_path": f.rel_path,
                        "size": f.size,
                        "ext": f.ext,
                        "width": meta.get("width"),
                        "height": meta.get("height"),
                        "has_thumb": bool(f.thumb_path),
                        "suggestion": "建议转为高质量 WebP / HEIF（保留画质并显著缩小体积）",
                        "estimated_savings": int(f.size * ratio),
                    }
                )

    total_est = sum(v["estimated_savings"] for v in video_candidates) + sum(
        i["estimated_savings"] for i in image_candidates
    )
    return {
        "video_candidates": video_candidates[:50],
        "image_candidates": image_candidates[:50],
        "total_estimated_savings": total_est,
    }
