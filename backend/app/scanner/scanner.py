from __future__ import annotations

import asyncio
import fnmatch
import mimetypes
import os
from dataclasses import dataclass
from pathlib import Path

import xxhash
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import FileRecord, Job, WatchedRoot, utcnow

DEFAULT_IGNORE_NAMES = {
    ".DS_Store",
    "Thumbs.db",
    "@eaDir",
    "#recycle",
    ".Trash",
    ".Trashes",
    ".Spotlight-V100",
    ".fseventsd",
    ".git",
    "node_modules",
    "__pycache__",
    ".omnivault_quarantine",
}

EXT_CATEGORY_MAP: dict[str, str] = {
    # Images
    **{
        ext: "image"
        for ext in (
            ".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp", ".tiff", ".tif",
            ".heic", ".heif", ".avif", ".svg", ".raw", ".cr2", ".cr3", ".arw",
            ".nef", ".dng", ".orf", ".rw2", ".psd",
        )
    },
    # Videos
    **{
        ext: "video"
        for ext in (
            ".mp4", ".mkv", ".mov", ".avi", ".webm", ".ts", ".m4v", ".wmv",
            ".flv", ".mpg", ".mpeg", ".m2ts", ".3gp",
        )
    },
    # Audio
    **{
        ext: "audio"
        for ext in (".mp3", ".flac", ".wav", ".m4a", ".ogg", ".aac", ".opus", ".wma", ".aiff")
    },
    # Documents
    **{
        ext: "document"
        for ext in (
            ".pdf", ".doc", ".docx", ".xls", ".xlsx", ".ppt", ".pptx",
            ".odt", ".ods", ".odp", ".rtf", ".txt", ".md", ".markdown", ".csv", ".tsv",
        )
    },
    # E-books
    **{ext: "ebook" for ext in (".epub", ".mobi", ".azw3", ".fb2", ".djvu", ".cbz", ".cbr")},
    # Code & Config
    **{
        ext: "code"
        for ext in (
            ".py", ".js", ".ts", ".tsx", ".jsx", ".go", ".rs", ".java", ".kt",
            ".c", ".cpp", ".h", ".hpp", ".cs", ".rb", ".php", ".swift", ".sh",
            ".bash", ".zsh", ".sql", ".json", ".yaml", ".yml", ".toml", ".ini",
            ".xml", ".html", ".css", ".scss", ".vue", ".svelte", ".tf",
        )
    },
    # Archives & Disk Images
    **{
        ext: "archive"
        for ext in (".zip", ".tar", ".gz", ".tgz", ".bz2", ".xz", ".7z", ".rar", ".iso", ".dmg")
    },
}

FAST_HASH_CHUNK = 64 * 1024  # 64 KiB


@dataclass
class ScanSummary:
    root_id: int
    root_path: str
    scanned_files: int = 0
    added: int = 0
    updated: int = 0
    unchanged: int = 0
    deleted: int = 0
    errors: int = 0


def classify_file(path: Path) -> tuple[str, str, str]:
    ext = path.suffix.lower()
    mime, _ = mimetypes.guess_type(path.name)
    mime = mime or "application/octet-stream"
    category = EXT_CATEGORY_MAP.get(ext)
    if not category:
        if mime.startswith("image/"):
            category = "image"
        elif mime.startswith("video/"):
            category = "video"
        elif mime.startswith("audio/"):
            category = "audio"
        elif mime.startswith("text/"):
            category = "document"
        else:
            category = "other"
    return ext, mime, category


def compute_fast_hash(file_path: Path, size: int) -> str:
    """Two-stage Stage-1 hash: xxHash64 of head 64KB + mid 64KB + tail 64KB + size."""
    h = xxhash.xxh64()
    h.update(str(size).encode("ascii"))
    if size <= 0:
        return h.hexdigest()

    with file_path.open("rb") as f:
        if size <= FAST_HASH_CHUNK * 3:
            h.update(f.read())
        else:
            h.update(f.read(FAST_HASH_CHUNK))
            f.seek(size // 2 - FAST_HASH_CHUNK // 2)
            h.update(f.read(FAST_HASH_CHUNK))
            f.seek(max(0, size - FAST_HASH_CHUNK))
            h.update(f.read(FAST_HASH_CHUNK))
    return h.hexdigest()


def compute_full_hash(file_path: Path) -> str:
    """Two-stage Stage-2 hash: streaming full-file xxHash64."""
    h = xxhash.xxh64()
    with file_path.open("rb") as f:
        while chunk := f.read(1024 * 1024):
            h.update(chunk)
    return h.hexdigest()


def _load_ignore_patterns(root_path: Path) -> list[str]:
    ignore_file = root_path / ".omnivaultignore"
    patterns: list[str] = []
    if ignore_file.is_file():
        try:
            for line in ignore_file.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = line.strip()
                if line and not line.startswith("#"):
                    patterns.append(line)
        except OSError:
            pass
    return patterns


def _is_ignored(name: str, rel_path: str, patterns: list[str]) -> bool:
    if name in DEFAULT_IGNORE_NAMES:
        return True
    for pat in patterns:
        if fnmatch.fnmatch(name, pat) or fnmatch.fnmatch(rel_path, pat):
            return True
    return False


@dataclass
class _DiscoveredFile:
    rel_path: str
    parent_dir: str
    filename: str
    ext: str
    mime_type: str
    category: str
    size: int
    inode: int
    mtime_ns: int
    abs_path: Path


def _walk_directory(root_path: Path) -> tuple[list[_DiscoveredFile], int]:
    """Synchronous os.scandir walk executed in a worker thread."""
    patterns = _load_ignore_patterns(root_path)
    discovered: list[_DiscoveredFile] = []
    errors = 0

    def _recurse(current: Path) -> None:
        nonlocal errors
        try:
            with os.scandir(current) as it:
                for entry in it:
                    try:
                        rel = os.path.relpath(entry.path, root_path)
                        if _is_ignored(entry.name, rel, patterns):
                            continue
                        if entry.is_dir(follow_symlinks=False):
                            _recurse(Path(entry.path))
                        elif entry.is_file(follow_symlinks=False):
                            st = entry.stat(follow_symlinks=False)
                            p = Path(entry.path)
                            ext, mime, cat = classify_file(p)
                            parent = os.path.dirname(rel) or "."
                            discovered.append(
                                _DiscoveredFile(
                                    rel_path=rel.replace("\\", "/"),
                                    parent_dir=parent.replace("\\", "/"),
                                    filename=entry.name,
                                    ext=ext,
                                    mime_type=mime,
                                    category=cat,
                                    size=st.st_size,
                                    inode=st.st_ino,
                                    mtime_ns=st.st_mtime_ns,
                                    abs_path=p,
                                )
                            )
                    except OSError:
                        errors += 1
        except OSError:
            errors += 1

    _recurse(root_path)
    return discovered, errors


async def scan_root(session: AsyncSession, root_id: int) -> ScanSummary:
    """Incrementally scan a WatchedRoot, diff against DB, and enqueue processing jobs."""
    root = await session.get(WatchedRoot, root_id)
    if root is None:
        raise ValueError(f"WatchedRoot {root_id} not found")

    root_path = Path(root.path)
    if not root_path.is_dir():
        raise FileNotFoundError(f"Root directory does not exist: {root_path}")

    discovered, walk_errors = await asyncio.to_thread(_walk_directory, root_path)
    summary = ScanSummary(
        root_id=root.id,
        root_path=root.path,
        scanned_files=len(discovered),
        errors=walk_errors,
    )

    existing_rows = (
        await session.execute(select(FileRecord).where(FileRecord.root_id == root.id))
    ).scalars().all()
    existing_by_rel = {f.rel_path: f for f in existing_rows}

    seen_rel_paths: set[str] = set()
    to_enqueue: list[FileRecord] = []

    for item in discovered:
        seen_rel_paths.add(item.rel_path)
        existing = existing_by_rel.get(item.rel_path)

        if existing is not None:
            unchanged = (
                not existing.is_deleted
                and existing.size == item.size
                and existing.mtime_ns == item.mtime_ns
                and existing.inode == item.inode
            )
            if unchanged:
                summary.unchanged += 1
                continue

            # File changed or restored
            try:
                fast_hash = await asyncio.to_thread(compute_fast_hash, item.abs_path, item.size)
            except OSError:
                fast_hash = None
                summary.errors += 1

            existing.parent_dir = item.parent_dir
            existing.filename = item.filename
            existing.ext = item.ext
            existing.mime_type = item.mime_type
            existing.category = item.category
            existing.size = item.size
            existing.inode = item.inode
            existing.mtime_ns = item.mtime_ns
            existing.fast_hash = fast_hash
            existing.full_hash = None
            existing.is_deleted = False
            existing.status = "pending"
            existing.last_error = None
            summary.updated += 1
            to_enqueue.append(existing)
        else:
            try:
                fast_hash = await asyncio.to_thread(compute_fast_hash, item.abs_path, item.size)
            except OSError:
                fast_hash = None
                summary.errors += 1

            record = FileRecord(
                root_id=root.id,
                rel_path=item.rel_path,
                parent_dir=item.parent_dir,
                filename=item.filename,
                ext=item.ext,
                mime_type=item.mime_type,
                category=item.category,
                size=item.size,
                inode=item.inode,
                mtime_ns=item.mtime_ns,
                fast_hash=fast_hash,
                status="pending",
                is_deleted=False,
            )
            session.add(record)
            summary.added += 1
            to_enqueue.append(record)

    # Mark missing files as soft-deleted
    for rel_path, existing in existing_by_rel.items():
        if rel_path not in seen_rel_paths and not existing.is_deleted:
            existing.is_deleted = True
            summary.deleted += 1

    await session.flush()

    # Enqueue processing jobs for new/updated files
    for rec in to_enqueue:
        session.add(
            Job(
                job_type="process_file",
                file_id=rec.id,
                root_id=root.id,
                priority=20,
                status="queued",
            )
        )

    root.last_scanned_at = utcnow()
    await session.commit()
    return summary
