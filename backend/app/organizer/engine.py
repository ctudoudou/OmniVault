from __future__ import annotations

import asyncio
import os
import re
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.analytics.service import find_exact_duplicates
from app.db.models import FileRecord, OrganizeAction, OrganizePlan, WatchedRoot, utcnow
from app.scanner.scanner import compute_full_hash

CATEGORY_FOLDER_MAP = {
    "image": "Photos",
    "video": "Videos",
    "audio": "Audio",
    "document": "Documents",
    "ebook": "Ebooks",
    "code": "Code",
    "archive": "Archives",
    "other": "Other",
}

DEFAULT_PROTECTED_COLLECTIONS = (
    "/Movie/",
    "/anime/",
    "/kura/",
    "/NSFW/",
    "/Projects/",
    "/LLM/",
    "/novelaileak/",
    "/社工数据库文件/",
    "/backup/其它资源/",
    "/backup/大学备份呢/",
    ".fcpbundle/",
)


def _is_excluded(rel_path: str, exclude_prefixes: list[str]) -> bool:
    norm = rel_path.replace("\\", "/").lstrip("/")
    for pref in exclude_prefixes:
        p = pref.strip().replace("\\", "/").strip("/")
        if not p:
            continue
        if norm == p or norm.startswith(p + "/") or f"/{p}/" in f"/{norm}":
            return True
    return False


def _priority_rank(rel_path: str) -> tuple[int, int, int, str]:
    """Lower tuple = HIGHER priority to KEEP during duplicate cleanup."""
    p = f"/{rel_path.replace(chr(92), '/')}"
    low = p.lower()
    if any(k in p for k in ("/Movie/", "/anime/", "/potato相冊/", "/Photos/", "/Books/", "/Music/", "/Projects/", "/NSFW/")):
        tier = 0
    elif "/kura/" in p or "/data/kura2/" in p:
        tier = 1
    elif "/aria2c/" in low or "/downloads/" in low:
        tier = 2
    elif "/backup/" in low or "/tmp/" in low:
        tier = 3
    else:
        tier = 2
    # Penalize copy suffixes like " 1.jpg", " 2.png", "(1)"
    name = Path(rel_path).stem
    is_copy_name = 1 if re.search(r"(\s+\d+|\(\d+\)|_copy|副本)$", name, re.IGNORECASE) else 0
    return (tier, is_copy_name, len(rel_path), rel_path)


def _is_junk_or_cache(rel_path: str, filename: str) -> bool:
    norm = rel_path.replace("\\", "/")
    low = norm.lower()
    if "transcoded media/" in low or "render files/" in low:
        return True
    if filename.lower().startswith("nextcloud.log") or filename.lower() == "owncloud.db":
        return True
    return False


def _is_protected_collection(rel_path: str) -> bool:
    padded = f"/{rel_path.replace(chr(92), '/')}"
    return any(marker in padded for marker in DEFAULT_PROTECTED_COLLECTIONS)


def _safe_folder_name(name: str, fallback: str = "Uncategorized") -> str:
    cleaned = re.sub(r'[\\/:*?"<>|]+', "_", (name or "").strip())
    return cleaned[:48] or fallback


def _extract_year_month(file_rec: FileRecord) -> tuple[str, str]:
    meta = (file_rec.analysis.metadata_json or {}) if file_rec.analysis else {}
    exif = meta.get("exif") if isinstance(meta, dict) else None
    if isinstance(exif, dict):
        dt_str = exif.get("DateTimeOriginal") or exif.get("DateTime")
        if isinstance(dt_str, str) and len(dt_str) >= 7:
            # EXIF format: "YYYY:MM:DD HH:MM:SS"
            parts = dt_str[:7].replace(":", "-").split("-")
            if len(parts) == 2 and parts[0].isdigit() and parts[1].isdigit():
                return parts[0], f"{parts[0]}-{parts[1]}"

    ts = file_rec.mtime_ns / 1e9 if file_rec.mtime_ns else 0
    dt = datetime.fromtimestamp(ts, tz=timezone.utc) if ts > 0 else utcnow()
    return f"{dt.year:04d}", f"{dt.year:04d}-{dt.month:02d}"


def _dedup_dst(dst: Path, reserved: set[str]) -> Path:
    candidate = dst
    counter = 1
    while str(candidate) in reserved:
        candidate = dst.with_name(f"{dst.stem}_{counter}{dst.suffix}")
        counter += 1
    reserved.add(str(candidate))
    return candidate


async def generate_organize_plan(
    session: AsyncSession,
    *,
    root_id: int,
    strategy: str = "by_category_date",
    target_base_dir: str | None = None,
    title: str | None = None,
    max_actions: int = 500,
    exclude_prefixes: list[str] | None = None,
) -> OrganizePlan:
    """Generate a dry-run OrganizePlan without touching any files on disk."""
    root = await session.get(WatchedRoot, root_id)
    if root is None:
        raise ValueError(f"WatchedRoot {root_id} not found")

    excludes = exclude_prefixes if exclude_prefixes is not None else ["myFiles/待分类删除", "待分类删除"]
    root_path = Path(root.path)
    base_dst = Path(target_base_dir) if target_base_dir else (root_path / "_OmniVault_Organized")

    plan_title = title or f"{root.name} — {strategy}"
    plan = OrganizePlan(title=plan_title, status="planned")
    session.add(plan)
    await session.flush()

    reserved: set[str] = set()
    actions: list[OrganizeAction] = []

    if strategy in ("dedup_quarantine", "priority_dedup_quarantine"):
        dup_groups = await find_exact_duplicates(session, limit=500)
        quarantine_dir = root_path / "_Quarantine" / f"plan_{plan.id}"
        for g in dup_groups:
            members = [
                m
                for m in g["files"]
                if m["root_id"] == root_id and not _is_excluded(m["rel_path"], excludes)
            ]
            if len(members) < 2:
                continue
            if strategy == "priority_dedup_quarantine":
                members.sort(key=lambda m: _priority_rank(m["rel_path"]))
            keep_src = root_path / members[0]["rel_path"]
            # Keep highest-priority member, quarantine redundant copies (recording keep_path for full_hash check)
            for dup in members[1:]:
                f = await session.get(FileRecord, dup["id"])
                if not f:
                    continue
                src = root_path / f.rel_path
                dst = _dedup_dst(quarantine_dir / f.rel_path, reserved)
                actions.append(
                    OrganizeAction(
                        plan_id=plan.id,
                        action_type="quarantine",
                        src_path=str(src),
                        dst_path=str(dst),
                        expected_size=f.size,
                        expected_mtime_ns=f.mtime_ns,
                        status="pending",
                        undo_payload={"keep_path": str(keep_src)},
                    )
                )
                if len(actions) >= max_actions:
                    break
            if len(actions) >= max_actions:
                break
    elif strategy == "junk_and_cache_cleanup":
        quarantine_dir = root_path / "_Quarantine" / f"plan_{plan.id}_cache"
        files = (
            await session.execute(
                select(FileRecord)
                .where(FileRecord.root_id == root_id, FileRecord.is_deleted.is_(False))
                .order_by(FileRecord.size.desc())
            )
        ).scalars().all()
        for f in files:
            if _is_excluded(f.rel_path, excludes):
                continue
            if not _is_junk_or_cache(f.rel_path, f.filename):
                continue
            src = root_path / f.rel_path
            dst = _dedup_dst(quarantine_dir / f.rel_path, reserved)
            actions.append(
                OrganizeAction(
                    plan_id=plan.id,
                    action_type="quarantine",
                    src_path=str(src),
                    dst_path=str(dst),
                    expected_size=f.size,
                    expected_mtime_ns=f.mtime_ns,
                    status="pending",
                )
            )
            if len(actions) >= max_actions:
                break
    else:
        files = (
            await session.execute(
                select(FileRecord)
                .options(selectinload(FileRecord.analysis))
                .where(FileRecord.root_id == root_id, FileRecord.is_deleted.is_(False))
                .order_by(FileRecord.size.desc())
                .limit(max_actions * 5 if strategy == "collection_safe_organize" else max_actions)
            )
        ).scalars().all()

        for f in files:
            if _is_excluded(f.rel_path, excludes):
                continue
            if strategy == "collection_safe_organize" and _is_protected_collection(f.rel_path):
                continue

            src = root_path / f.rel_path
            top_folder = CATEGORY_FOLDER_MAP.get(f.category, "Other")

            if strategy == "collection_safe_organize":
                if f.ext.lower() in (".img", ".iso", ".xz", ".gz", ".7z", ".dmg", ".pkg", ".exe") and (
                    "openwrt" in f.filename.lower()
                    or "bleachwrt" in f.filename.lower()
                    or "debian" in f.filename.lower()
                    or "aosp" in f.rel_path.lower()
                    or "lineage" in f.filename.lower()
                    or "pixel" in f.filename.lower()
                ):
                    sub_dir = base_dst / "Workspace" / "Firmware_OS"
                elif f.category in ("image", "video"):
                    year, ym = _extract_year_month(f)
                    sub_dir = base_dst / top_folder / year / ym
                else:
                    sub_dir = base_dst / top_folder
            elif strategy == "by_ai_category":
                ai_cat = (
                    f.analysis.ai_category
                    if f.analysis and f.analysis.ai_category
                    else top_folder
                )
                sub_dir = base_dst / _safe_folder_name(ai_cat, top_folder)
            else:
                year, ym = _extract_year_month(f)
                if f.category in ("image", "video"):
                    sub_dir = base_dst / top_folder / year / ym
                elif f.analysis and f.analysis.ai_category:
                    sub_dir = base_dst / top_folder / _safe_folder_name(f.analysis.ai_category)
                else:
                    sub_dir = base_dst / top_folder / year

            dst = _dedup_dst(sub_dir / f.filename, reserved)
            if str(src) == str(dst):
                continue

            actions.append(
                OrganizeAction(
                    plan_id=plan.id,
                    action_type="move",
                    src_path=str(src),
                    dst_path=str(dst),
                    expected_size=f.size,
                    expected_mtime_ns=f.mtime_ns,
                    status="pending",
                )
            )
            if len(actions) >= max_actions:
                break

    for act in actions:
        session.add(act)
    await session.commit()
    await session.refresh(plan)
    return plan


def _safe_move_file(src: Path, dst: Path) -> None:
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.move(str(src), str(dst))


async def execute_plan(session: AsyncSession, plan_id: int) -> dict[str, Any]:
    """Execute an approved OrganizePlan with pre-flight optimistic lock checks & undo journal."""
    plan = (
        await session.execute(
            select(OrganizePlan)
            .options(selectinload(OrganizePlan.actions))
            .where(OrganizePlan.id == plan_id)
        )
    ).scalar_one_or_none()
    if plan is None:
        raise ValueError(f"Plan {plan_id} not found")
    if plan.status not in ("planned", "approved", "draft"):
        raise RuntimeError(f"Plan status '{plan.status}' cannot be executed.")

    plan.status = "executing"
    await session.commit()

    succeeded = 0
    failed = 0
    errors: list[str] = []
    full_hash_cache: dict[str, str] = {}

    async def _get_full_hash(p: Path) -> str:
        key = str(p)
        if key not in full_hash_cache:
            full_hash_cache[key] = await asyncio.to_thread(compute_full_hash, p)
        return full_hash_cache[key]

    for act in plan.actions:
        if act.status != "pending" or not act.dst_path:
            continue
        src = Path(act.src_path)
        dst = Path(act.dst_path)

        try:
            if not src.is_file():
                raise FileNotFoundError(f"Source missing: {src}")
            st = src.stat()
            if act.expected_size and st.st_size != act.expected_size:
                raise RuntimeError(f"File size changed since planning: {src}")
            if dst.exists():
                raise FileExistsError(f"Destination already exists: {dst}")

            # Mandatory byte-for-byte full_hash verification for duplicate quarantine actions
            keep_path_str = (
                act.undo_payload.get("keep_path")
                if isinstance(act.undo_payload, dict)
                else None
            )
            verified_hash: str | None = None
            if act.action_type == "quarantine" and keep_path_str:
                keep_path = Path(keep_path_str)
                if not keep_path.is_file():
                    raise RuntimeError(f"保留主副本不存在，已自动跳过以防丢失: {keep_path}")
                if keep_path.stat().st_size != st.st_size:
                    raise RuntimeError("主副本与待隔离文件大小不一致，已自动跳过")
                src_full = await _get_full_hash(src)
                keep_full = await _get_full_hash(keep_path)
                if src_full != keep_full:
                    raise RuntimeError("全文件哈希不一致（仅采样相同），已自动跳过以防误伤")
                verified_hash = src_full

            # Verify target directory is writable (blocks accidental execution on :ro mounts)
            await asyncio.to_thread(_safe_move_file, src, dst)
            act.status = "completed"
            payload: dict[str, Any] = {"from": str(dst), "to": str(src)}
            if keep_path_str:
                payload["keep_path"] = keep_path_str
            if verified_hash:
                payload["verified_full_hash"] = verified_hash
            act.undo_payload = payload
            succeeded += 1
        except OSError as exc:
            act.status = "failed"
            msg = str(exc)
            if "Read-only file system" in msg or exc.errno == 30:
                msg = "目录为只读挂载 (:ro)，请在 Unraid 容器配置中改为 :rw 后再执行整理。"
            act.undo_payload = {"error": msg}
            errors.append(f"{src.name}: {msg}")
            failed += 1
            if exc.errno == 30:
                # Fail fast on read-only filesystem
                break
        except Exception as exc:
            act.status = "failed"
            act.undo_payload = {"error": str(exc)}
            errors.append(f"{src.name}: {exc}")
            failed += 1

    plan.executed_at = utcnow()
    plan.status = "completed" if failed == 0 else ("partial_failed" if succeeded > 0 else "planned")
    await session.commit()
    return {
        "plan_id": plan.id,
        "status": plan.status,
        "succeeded": succeeded,
        "failed": failed,
        "errors": errors[:10],
    }


async def rollback_plan(session: AsyncSession, plan_id: int) -> dict[str, Any]:
    """Undo all completed actions in reverse order using the recorded Undo Journal."""
    plan = (
        await session.execute(
            select(OrganizePlan)
            .options(selectinload(OrganizePlan.actions))
            .where(OrganizePlan.id == plan_id)
        )
    ).scalar_one_or_none()
    if plan is None:
        raise ValueError(f"Plan {plan_id} not found")

    reverted = 0
    failed = 0
    for act in reversed(plan.actions):
        if act.status != "completed" or not act.undo_payload:
            continue
        cur = Path(act.undo_payload["from"])
        orig = Path(act.undo_payload["to"])
        try:
            if cur.is_file() and not orig.exists():
                await asyncio.to_thread(_safe_move_file, cur, orig)
                act.status = "rolled_back"
                reverted += 1
            else:
                failed += 1
        except Exception:
            failed += 1

    if failed == 0 and reverted > 0:
        plan.status = "rolled_back"
    await session.commit()
    return {"plan_id": plan.id, "status": plan.status, "reverted": reverted, "failed": failed}
