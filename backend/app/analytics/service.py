from __future__ import annotations

from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import FileRecord, Job, WatchedRoot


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
