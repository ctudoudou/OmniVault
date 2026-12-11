from __future__ import annotations

import asyncio
import json
import re
import shutil
import subprocess
from pathlib import Path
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


def _is_informative_phash(h: str) -> bool:
    """Reject degenerate/blank/solid-color/black-frame dHash values."""
    if not h or len(h) != 16:
        return False
    # Reject repeating 1-byte or 2-byte patterns (e.g. 0000..., ffff..., aaaa..., 5555...)
    if len(set(h)) <= 2 or h == h[:2] * 8 or h == h[:4] * 4:
        return False
    try:
        bits = int(h, 16).bit_count()
    except ValueError:
        return False
    # Extremely low or high bit density indicates flat/black/white frames
    return 6 <= bits <= 58


async def find_visual_duplicates(
    session: AsyncSession,
    max_distance: int = 5,
    limit: int = 40,
) -> list[dict[str, Any]]:
    """Cluster visually similar STILL IMAGES using 64-bit dHash Hamming distance."""
    rows = (
        await session.execute(
            select(FileRecord)
            .options(selectinload(FileRecord.analysis))
            .where(
                FileRecord.is_deleted.is_(False),
                FileRecord.phash.is_not(None),
                FileRecord.category == "image",
            )
            .order_by(FileRecord.size.desc())
            .limit(2000)
        )
    ).scalars().all()

    rows = [r for r in rows if r.phash and _is_informative_phash(r.phash)]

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


CODEC_LABELS = {
    "h264": "H.264 (AVC)",
    "hevc": "H.265 (HEVC)",
    "h265": "H.265 (HEVC)",
    "av1": "AV1",
    "vp9": "VP9",
    "vp8": "VP8",
    "mpeg4": "MPEG-4",
    "mpeg2video": "MPEG-2",
    "vc1": "VC-1",
    "mjpeg": "MJPEG",
    "prores": "Apple ProRes",
    "wmv3": "WMV3",
}

LEGACY_VIDEO_CODECS = {"h264", "mpeg4", "mpeg2video", "vc1", "mjpeg", "prores", "vp8", "wmv3"}


def _guess_codec_from_filename(filename: str) -> str | None:
    low = filename.lower()
    if re.search(r"(^|[\W_])(hevc|x265|h\.?265)([\W_]|$)", low):
        return "hevc"
    if re.search(r"(^|[\W_])(av1)([\W_]|$)", low):
        return "av1"
    if re.search(r"(^|[\W_])(x264|h\.?264|avc)([\W_]|$)", low):
        return "h264"
    return None


def _ffprobe_video_header(file_path: Path) -> dict[str, Any]:
    """Fast header-only ffprobe (~50-150ms even on 80GB MKV/M2TS)."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe or not file_path.is_file():
        return {}
    try:
        proc = subprocess.run(
            [
                ffprobe,
                "-v",
                "quiet",
                "-print_format",
                "json",
                "-show_format",
                "-show_streams",
                str(file_path),
            ],
            capture_output=True,
            text=True,
            timeout=12,
            check=False,
        )
        if proc.returncode != 0 or not proc.stdout:
            return {}
        data = json.loads(proc.stdout)
        meta: dict[str, Any] = {}
        fmt = data.get("format", {})
        if "duration" in fmt:
            meta["duration_sec"] = round(float(fmt["duration"]), 2)
        if "bit_rate" in fmt:
            meta["bit_rate"] = int(fmt["bit_rate"])
        meta["format_name"] = fmt.get("format_name")
        for st in data.get("streams", []):
            if st.get("codec_type") == "video" and "video_codec" not in meta:
                meta["video_codec"] = (st.get("codec_name") or "").lower()
                meta["width"] = st.get("width")
                meta["height"] = st.get("height")
                meta["pix_fmt"] = st.get("pix_fmt")
                meta["color_transfer"] = st.get("color_transfer")
            elif st.get("codec_type") == "audio" and "audio_codec" not in meta:
                meta["audio_codec"] = (st.get("codec_name") or "").lower()
        return meta
    except Exception:
        return {}


async def probe_large_videos(session: AsyncSession, limit: int = 50) -> dict[str, int]:
    """Run fast header-only ffprobe on the largest unprobed videos and persist metadata."""
    rows = (
        await session.execute(
            select(FileRecord)
            .options(selectinload(FileRecord.analysis), selectinload(FileRecord.root))
            .where(
                FileRecord.is_deleted.is_(False),
                FileRecord.category == "video",
                FileRecord.size >= 200 * 1024 * 1024,
            )
            .order_by(FileRecord.size.desc())
            .limit(limit * 2)
        )
    ).scalars().all()

    targets: list[tuple[FileRecord, Path]] = []
    for f in rows:
        meta = (f.analysis.metadata_json or {}) if f.analysis else {}
        if meta.get("video_codec"):
            continue
        if f.root:
            targets.append((f, Path(f.root.path) / f.rel_path))
        if len(targets) >= limit:
            break

    sem = asyncio.Semaphore(4)

    async def _probe_one(f: FileRecord, p: Path) -> tuple[FileRecord, dict[str, Any]]:
        async with sem:
            return f, await asyncio.to_thread(_ffprobe_video_header, p)

    results = await asyncio.gather(*(_probe_one(f, p) for f, p in targets))

    probed = 0
    failed = 0
    for f, new_meta in results:
        if not new_meta.get("video_codec"):
            failed += 1
            continue
        analysis = f.analysis
        if analysis is None:
            analysis = FileAnalysis(file_id=f.id, metadata_json=new_meta)
            session.add(analysis)
        else:
            merged = dict(analysis.metadata_json or {})
            merged.update(new_meta)
            analysis.metadata_json = merged
        probed += 1

    await session.commit()
    return {"checked": len(targets), "probed": probed, "failed": failed}


async def get_media_optimization_report(session: AsyncSession) -> dict[str, Any]:
    """Identify images & videos that can reclaim significant space with real codec awareness."""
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
    unprobed_video_count = 0

    for f in rows:
        meta = (f.analysis.metadata_json or {}) if f.analysis else {}
        if f.category == "video" and f.size >= 200 * 1024 * 1024:
            real_codec = (meta.get("video_codec") or "").lower() or None
            probed = real_codec is not None
            if not probed:
                unprobed_video_count += 1
            effective_codec = real_codec or _guess_codec_from_filename(f.filename)

            bit_rate = meta.get("bit_rate")
            duration_sec = meta.get("duration_sec")
            if not bit_rate and duration_sec and float(duration_sec) > 0:
                bit_rate = int((f.size * 8) / float(duration_sec))
            bitrate_mbps = round(bit_rate / 1_000_000, 1) if bit_rate else None

            pix_fmt = str(meta.get("pix_fmt") or "")
            color_transfer = str(meta.get("color_transfer") or "")
            is_hdr = "10" in pix_fmt or color_transfer in ("smpte2084", "arib-std-b67")

            # Already AV1 -> optimal, skip
            if effective_codec == "av1":
                continue

            if effective_codec in ("hevc", "h265"):
                # Already HEVC: only suggest if ultra-high-bitrate remux (>= 30 Mbps or >= 35 GB)
                is_remux = (bitrate_mbps is not None and bitrate_mbps >= 30.0) or f.size >= 35 * 1024 * 1024 * 1024
                if not is_remux:
                    continue
                est_savings = int(f.size * 0.35)
                tier = "high_bitrate_hevc"
                suggestion = "已是 HEVC 高码率原盘，可选压制为中码率 HEVC 或 AV1（预计节省 ~35%）"
            elif effective_codec in LEGACY_VIDEO_CODECS:
                est_savings = int(f.size * 0.45)
                tier = "legacy"
                suggestion = "旧编码大体积视频，强烈建议转码为 H.265 (HEVC) / AV1（预计节省 ~45%）"
            else:
                # Unknown / unprobed codec (e.g. .m2ts, IMG_*.mov)
                est_savings = int(f.size * 0.40)
                tier = "unprobed"
                suggestion = "尚未探测原编码，建议点击上方「探测原编码」确认后再决定是否转码"

            codec_key = effective_codec or "unprobed"
            video_candidates.append(
                {
                    "id": f.id,
                    "filename": f.filename,
                    "rel_path": f.rel_path,
                    "size": f.size,
                    "codec": codec_key,
                    "codec_label": CODEC_LABELS.get(codec_key, codec_key.upper() if effective_codec else "待探测"),
                    "probed": probed,
                    "tier": tier,
                    "bitrate_mbps": bitrate_mbps,
                    "is_hdr": is_hdr,
                    "width": meta.get("width"),
                    "height": meta.get("height"),
                    "duration_sec": duration_sec,
                    "suggestion": suggestion,
                    "estimated_savings": est_savings,
                }
            )
        elif f.category == "image":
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

    # Sort true legacy codecs first, then high-bitrate HEVC, then unprobed
    tier_order = {"legacy": 0, "high_bitrate_hevc": 1, "unprobed": 2}
    video_candidates.sort(key=lambda v: (tier_order.get(v["tier"], 9), -v["size"]))

    total_est = sum(v["estimated_savings"] for v in video_candidates) + sum(
        i["estimated_savings"] for i in image_candidates
    )
    return {
        "video_candidates": video_candidates[:50],
        "image_candidates": image_candidates[:50],
        "unprobed_video_count": unprobed_video_count,
        "total_estimated_savings": total_est,
    }
