from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from pathlib import Path

from sqlalchemy import delete, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.ai.router import (
    AnalysisOutput,
    PrivacyPolicyViolationError,
    analyze_image_vlm,
    analyze_text_llm,
    embed_texts,
    select_provider,
)
from app.core.automation import AutomationPolicy, get_automation_policy, is_within_run_window
from app.core.config import settings
from app.db.models import FileAnalysis, FileChunk, FileRecord, FileTag, Job, Tag, WatchedRoot, utcnow
from app.db.session import DatabaseManager, db_manager
from app.pipeline.extractor import chunk_text, extract_file
from app.scanner.scanner import scan_root

logger = logging.getLogger("omnivault.worker")

BINARY_RULE_EXTS = {
    ".img": ("系统与固件镜像", ["镜像", "固件"]),
    ".iso": ("系统与光盘镜像", ["ISO镜像", "系统安装"]),
    ".dmg": ("macOS 软件镜像", ["macOS", "安装包"]),
    ".pkg": ("macOS 安装包", ["macOS", "安装包"]),
    ".exe": ("Windows 安装程序", ["Windows", "安装包"]),
    ".msi": ("Windows 安装包", ["Windows", "安装包"]),
    ".apk": ("Android 安装包", ["Android", "安装包"]),
    ".deb": ("Linux 软件包", ["Linux", "软件包"]),
    ".rpm": ("Linux 软件包", ["Linux", "软件包"]),
    ".vmdk": ("虚拟机磁盘镜像", ["虚拟机", "镜像"]),
    ".qcow2": ("虚拟机磁盘镜像", ["虚拟机", "镜像"]),
    ".bin": ("二进制固件/数据", ["二进制"]),
}


async def sync_fts_entry(
    session: AsyncSession,
    file_rec: FileRecord,
    analysis: FileAnalysis | None,
    tag_names: list[str],
    is_sqlite: bool,
) -> None:
    if not is_sqlite:
        return
    await session.execute(
        text("DELETE FROM files_fts WHERE file_id = :fid"),
        {"fid": file_rec.id},
    )
    await session.execute(
        text(
            """
            INSERT INTO files_fts (file_id, filename, rel_path, summary, ocr_text, extracted_text, tags)
            VALUES (:fid, :filename, :rel_path, :summary, :ocr_text, :extracted_text, :tags)
            """
        ),
        {
            "fid": file_rec.id,
            "filename": file_rec.filename,
            "rel_path": file_rec.rel_path,
            "summary": (analysis.summary or "") if analysis else "",
            "ocr_text": (analysis.ocr_text or "") if analysis else "",
            "extracted_text": ((analysis.extracted_text or "")[:12000]) if analysis else "",
            "tags": " ".join(tag_names),
        },
    )


async def _upsert_tags(
    session: AsyncSession, file_id: int, tag_names: list[str], source: str = "ai"
) -> list[str]:
    cleaned = sorted({t.strip() for t in tag_names if t and t.strip()})
    if not cleaned:
        return []
    await session.execute(
        delete(FileTag).where(FileTag.file_id == file_id, FileTag.source == source)
    )
    for name in cleaned:
        tag = (await session.execute(select(Tag).where(Tag.name == name))).scalar_one_or_none()
        if tag is None:
            tag = Tag(name=name)
            session.add(tag)
            await session.flush()
        session.add(FileTag(file_id=file_id, tag_id=tag.id, source=source, confidence=0.9))
    return cleaned


async def _try_reuse_duplicate_analysis(
    session: AsyncSession,
    file_rec: FileRecord,
    is_sqlite: bool,
) -> bool:
    """Clone AI analysis, tags, and embeddings from an already-processed identical file."""
    if not file_rec.fast_hash or file_rec.size <= 0:
        return False

    donor = (
        await session.execute(
            select(FileRecord)
            .options(
                selectinload(FileRecord.analysis),
                selectinload(FileRecord.chunks),
                selectinload(FileRecord.file_tags).selectinload(FileTag.tag),
            )
            .where(
                FileRecord.id != file_rec.id,
                FileRecord.is_deleted.is_(False),
                FileRecord.size == file_rec.size,
                FileRecord.fast_hash == file_rec.fast_hash,
                FileRecord.status.in_(("analyzed", "embedded")),
            )
            .limit(1)
        )
    ).scalar_one_or_none()

    if donor is None or donor.analysis is None:
        return False

    if donor.thumb_path and not file_rec.thumb_path:
        file_rec.thumb_path = donor.thumb_path
    if donor.phash and not file_rec.phash:
        file_rec.phash = donor.phash

    analysis = (
        await session.execute(select(FileAnalysis).where(FileAnalysis.file_id == file_rec.id))
    ).scalar_one_or_none()
    if analysis is None:
        analysis = FileAnalysis(file_id=file_rec.id)
        session.add(analysis)

    analysis.summary = donor.analysis.summary
    analysis.extracted_text = donor.analysis.extracted_text
    analysis.ocr_text = donor.analysis.ocr_text
    analysis.transcript = donor.analysis.transcript
    analysis.metadata_json = donor.analysis.metadata_json
    analysis.ai_category = donor.analysis.ai_category
    analysis.suggested_name = donor.analysis.suggested_name
    base_model = donor.analysis.model_used or "cached"
    analysis.model_used = base_model if base_model.startswith("reused:") else f"reused:{base_model}"
    analysis.analyzed_at = utcnow()

    donor_tags = [ft.tag.name for ft in donor.file_tags if ft.tag]
    tag_names = await _upsert_tags(session, file_rec.id, donor_tags, source="ai")

    await session.execute(delete(FileChunk).where(FileChunk.file_id == file_rec.id))
    has_vec = False
    for ch in donor.chunks:
        if ch.embedding:
            has_vec = True
        session.add(
            FileChunk(
                file_id=file_rec.id,
                chunk_index=ch.chunk_index,
                content=ch.content,
                embedding=ch.embedding,
                embedding_model=ch.embedding_model,
            )
        )

    file_rec.status = "embedded" if has_vec else "analyzed"
    await sync_fts_entry(session, file_rec, analysis, tag_names, is_sqlite=is_sqlite)
    await session.commit()
    return True


async def _try_rule_classify_binary(
    session: AsyncSession,
    file_rec: FileRecord,
    is_sqlite: bool,
) -> bool:
    """Fast rule-based classification for large firmware/ISO/installer binaries."""
    rule = BINARY_RULE_EXTS.get(file_rec.ext.lower())
    if not rule:
        return False

    ai_cat, base_tags = rule
    tags = list(base_tags)
    lower_name = file_rec.filename.lower()
    if any(k in lower_name for k in ("openwrt", "bleachwrt", "immortalwrt", "istoreos")):
        ai_cat = "路由器固件镜像"
        tags.extend(["OpenWrt", "软路由"])
    elif any(k in lower_name for k in ("ubuntu", "debian", "windows", "macos", "unraid")):
        ai_cat = "操作系统镜像"
        tags.append("操作系统")

    analysis = (
        await session.execute(select(FileAnalysis).where(FileAnalysis.file_id == file_rec.id))
    ).scalar_one_or_none()
    if analysis is None:
        analysis = FileAnalysis(file_id=file_rec.id)
        session.add(analysis)

    analysis.ai_category = ai_cat
    analysis.summary = f"{ai_cat}：{file_rec.filename}（规则引擎快速归类，已跳过重型多模态推理）"
    analysis.model_used = "rule-engine"
    analysis.analyzed_at = utcnow()

    tag_names = await _upsert_tags(session, file_rec.id, tags, source="rule")
    file_rec.status = "analyzed"
    await sync_fts_entry(session, file_rec, analysis, tag_names, is_sqlite=is_sqlite)
    await session.commit()
    return True


def is_root_scan_due(root: WatchedRoot, now: datetime | None = None) -> bool:
    """Check whether a WatchedRoot's periodic auto-scan schedule is due."""
    sched = (root.scan_cron or "").strip().lower()
    if not sched or sched == "manual":
        return False

    now_utc = now or utcnow()
    last = root.last_scanned_at
    if last is not None and last.tzinfo is None:
        last = last.replace(tzinfo=timezone.utc)

    if sched == "hourly":
        return last is None or (now_utc - last) >= timedelta(hours=1)
    if sched == "every_6h":
        return last is None or (now_utc - last) >= timedelta(hours=6)
    if sched == "daily_02":
        local_now = datetime.now()
        if local_now.hour != 2:
            return False
        return last is None or (now_utc - last) >= timedelta(hours=20)
    if sched == "weekly":
        return last is None or (now_utc - last) >= timedelta(days=7)
    return False


async def process_file_job(
    session: AsyncSession,
    file_id: int,
    is_sqlite: bool = True,
    thumbs_dir: Path | None = None,
    policy: AutomationPolicy | None = None,
    force_reanalyze: bool = False,
) -> None:
    file_rec = await session.get(FileRecord, file_id)
    if file_rec is None or file_rec.is_deleted:
        return

    root = await session.get(WatchedRoot, file_rec.root_id)
    if root is None:
        return

    abs_path = Path(root.path) / file_rec.rel_path
    if not abs_path.is_file():
        file_rec.is_deleted = True
        await session.commit()
        return

    active_policy = policy or await get_automation_policy(session)

    # 0a. Fast-path: Reuse AI results from an identical already-analyzed file
    if active_policy.reuse_duplicate_ai and not force_reanalyze:
        if await _try_reuse_duplicate_analysis(session, file_rec, is_sqlite=is_sqlite):
            return

    # 0b. Fast-path: Rule-based classification for large firmware/ISO/installers
    if active_policy.rule_classify_binaries:
        if await _try_rule_classify_binary(session, file_rec, is_sqlite=is_sqlite):
            return

    # 1. Local preprocessing & extraction (with timeout guard against corrupt/huge files)
    try:
        ext_res = await asyncio.wait_for(
            extract_file(abs_path, file_rec.id, file_rec.category, thumbs_dir=thumbs_dir),
            timeout=45.0,
        )
    except asyncio.TimeoutError:
        logger.warning("Extraction timed out for file %s (%s)", file_rec.id, file_rec.filename)
        ext_res = await extract_file(abs_path, file_rec.id, "other", thumbs_dir=thumbs_dir)

    if ext_res.thumb_path:
        file_rec.thumb_path = ext_res.thumb_path
    if ext_res.phash:
        file_rec.phash = ext_res.phash

    analysis = (
        await session.execute(select(FileAnalysis).where(FileAnalysis.file_id == file_rec.id))
    ).scalar_one_or_none()
    if analysis is None:
        analysis = FileAnalysis(file_id=file_rec.id)
        session.add(analysis)

    analysis.extracted_text = (ext_res.extracted_text or analysis.extracted_text or "").replace("\x00", "") or None
    analysis.metadata_json = ext_res.metadata or analysis.metadata_json
    file_rec.status = "extracted"
    await session.flush()

    # 2. AI multimodal understanding (reserve heavy VLM/LLM for image/video/document/ebook)
    ai_out: AnalysisOutput | None = None
    tag_names: list[str] = []
    try:
        if file_rec.category in ("image", "video") and ext_res.thumb_path:
            vlm_provider = await select_provider(session, "vlm", root.privacy_policy)
            if vlm_provider:
                ai_out = await analyze_image_vlm(
                    vlm_provider,
                    Path(ext_res.thumb_path),
                    file_rec.filename,
                    ext_res.metadata,
                    category=file_rec.category,
                    rel_path=file_rec.rel_path,
                )
        elif file_rec.category in ("document", "ebook") and ext_res.extracted_text:
            llm_provider = await select_provider(session, "llm", root.privacy_policy)
            if llm_provider:
                ai_out = await analyze_text_llm(
                    llm_provider,
                    ext_res.extracted_text,
                    file_rec.filename,
                    file_rec.category,
                    ext_res.metadata,
                    rel_path=file_rec.rel_path,
                )
    except PrivacyPolicyViolationError as exc:
        logger.warning("Privacy policy blocked AI for file %s: %s", file_rec.id, exc)
        file_rec.last_error = str(exc)

    if ai_out:
        analysis.summary = ai_out.summary
        analysis.ocr_text = ai_out.ocr_text or analysis.ocr_text
        analysis.ai_category = ai_out.ai_category
        analysis.suggested_name = ai_out.suggested_name
        analysis.model_used = ai_out.model_used
        analysis.analyzed_at = utcnow()
        tag_names = await _upsert_tags(session, file_rec.id, ai_out.tags)
        file_rec.status = "analyzed"

    # 3. Chunking & Embedding
    combined_parts = [
        f"File: {file_rec.filename} ({file_rec.rel_path})",
        analysis.summary or "",
        analysis.ocr_text or "",
        " ".join(tag_names),
        (analysis.extracted_text or "")[:8000],
    ]
    combined_text = "\n".join(p for p in combined_parts if p).strip()
    chunks = chunk_text(combined_text, settings.chunk_size, settings.chunk_overlap)[:12]

    await session.execute(delete(FileChunk).where(FileChunk.file_id == file_rec.id))
    vectors: list[list[float]] = []
    embed_model: str | None = None
    if chunks:
        try:
            emb_provider = await select_provider(session, "embedding", root.privacy_policy)
            if emb_provider and emb_provider.embedding_model:
                vectors = await embed_texts(emb_provider, chunks)
                embed_model = emb_provider.embedding_model
        except PrivacyPolicyViolationError:
            pass
        except Exception as exc:
            logger.warning("Embedding failed for file %s: %s", file_rec.id, exc)

    for idx, content in enumerate(chunks):
        vec = vectors[idx] if idx < len(vectors) else None
        session.add(
            FileChunk(
                file_id=file_rec.id,
                chunk_index=idx,
                content=content,
                embedding=vec,
                embedding_model=embed_model if vec else None,
            )
        )

    if vectors:
        file_rec.status = "embedded"

    await sync_fts_entry(session, file_rec, analysis, tag_names, is_sqlite=is_sqlite)
    await session.commit()


class BackgroundWorker:
    """Async DB-backed background worker with quiet-hours & periodic auto-scan scheduler."""

    def __init__(self, manager: DatabaseManager | None = None) -> None:
        self.manager = manager or db_manager
        self._worker_tasks: list[asyncio.Task[None]] = []
        self._scheduler_task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self._claim_lock = asyncio.Lock()
        self.paused = False
        self.scanning_roots: set[int] = set()
        self.last_scan_summaries: dict[int, dict[str, int | str]] = {}
        self._scan_tasks: dict[int, asyncio.Task[None]] = {}

    def start_background_scan(self, root_id: int) -> bool:
        """Kick off an independent background scan task for root_id. Returns False if already running."""
        if root_id in self.scanning_roots:
            return False
        self.scanning_roots.add(root_id)

        async def _runner() -> None:
            try:
                if self.manager.session_factory is None:
                    return
                async with self.manager.session_factory() as session:
                    summary = await scan_root(
                        session,
                        root_id,
                        progress_cb=lambda info: self.last_scan_summaries.__setitem__(root_id, info),
                    )
                    self.last_scan_summaries[root_id] = {
                        "phase": "done",
                        "scanned_files": summary.scanned_files,
                        "added": summary.added,
                        "updated": summary.updated,
                        "unchanged": summary.unchanged,
                        "deleted": summary.deleted,
                        "errors": summary.errors,
                    }
            except Exception as exc:
                logger.exception("Background scan failed for root %s: %s", root_id, exc)
                self.last_scan_summaries[root_id] = {"error": str(exc)}
            finally:
                self.scanning_roots.discard(root_id)
                self._scan_tasks.pop(root_id, None)

        self._scan_tasks[root_id] = asyncio.create_task(_runner(), name=f"omnivault-scan-{root_id}")
        return True

    def start(self) -> None:
        self._stop_event.clear()
        if not self._worker_tasks or all(t.done() for t in self._worker_tasks):
            # Spawn 4 independent non-blocking worker slots (each checks dynamic concurrency)
            self._worker_tasks = [
                asyncio.create_task(self._worker_slot_loop(slot), name=f"omnivault-worker-{slot}")
                for slot in range(4)
            ]
        if self._scheduler_task is None or self._scheduler_task.done():
            self._scheduler_task = asyncio.create_task(
                self._scheduler_loop(), name="omnivault-scheduler"
            )

    async def stop(self) -> None:
        self._stop_event.set()
        for t in [*self._worker_tasks, self._scheduler_task]:
            if t is not None:
                t.cancel()
                try:
                    await t
                except asyncio.CancelledError:
                    pass
        self._worker_tasks = []
        self._scheduler_task = None

    async def _recover_stale_jobs(self) -> None:
        if self.manager.session_factory is None:
            return
        try:
            async with self.manager.session_factory() as session:
                res = await session.execute(
                    update(Job).where(Job.status == "running").values(status="queued")
                )
                await session.commit()
                if res.rowcount:
                    logger.info("Recovered %s stale running jobs back to queued.", res.rowcount)
        except Exception as exc:
            logger.warning("Failed to recover stale jobs: %s", exc)

    async def _scheduler_loop(self) -> None:
        logger.info("OmniVault periodic auto-scan scheduler started.")
        await self._recover_stale_jobs()
        while not self._stop_event.is_set():
            try:
                if not self.paused and self.manager.session_factory is not None:
                    async with self.manager.session_factory() as session:
                        roots = (await session.execute(select(WatchedRoot))).scalars().all()
                        for r in roots:
                            if is_root_scan_due(r):
                                logger.info("Auto-scan triggered for root '%s' (%s)", r.name, r.scan_cron)
                                self.start_background_scan(r.id)
            except Exception as exc:
                logger.warning("Scheduler loop error: %s", exc)
            await asyncio.sleep(60)

    async def _worker_slot_loop(self, slot: int) -> None:
        logger.info("OmniVault worker slot %s started.", slot)
        # Small stagger so slot 0 recovers stale jobs first
        await asyncio.sleep(0.3 * slot)
        while not self._stop_event.is_set():
            try:
                if self.paused:
                    await asyncio.sleep(settings.worker_poll_interval)
                    continue

                if self.manager.session_factory is not None:
                    async with self.manager.session_factory() as session:
                        policy = await get_automation_policy(session)
                    if not is_within_run_window(policy) or slot >= max(1, policy.worker_concurrency):
                        await asyncio.sleep(5)
                        continue

                processed = await self.run_one_job()
                if not processed:
                    await asyncio.sleep(settings.worker_poll_interval)
            except asyncio.CancelledError:
                raise
            except Exception as exc:
                logger.exception("Worker slot %s loop error (auto-recovering): %s", slot, exc)
                await asyncio.sleep(3)

    async def run_one_job(self) -> bool:
        if self.manager.session_factory is None:
            return False

        job_id: int | None = None
        job_type: str = ""
        file_id: int | None = None

        # Atomic claim: PostgreSQL FOR UPDATE SKIP LOCKED (or asyncio.Lock for SQLite)
        async with self._claim_lock:
            async with self.manager.session_factory() as session:
                now = utcnow()
                stmt = (
                    select(Job)
                    .where(Job.status == "queued", Job.run_after <= now)
                    .order_by(Job.priority.desc(), Job.id.asc())
                    .limit(1)
                )
                if not self.manager.is_sqlite:
                    stmt = stmt.with_for_update(skip_locked=True)

                job = (await session.execute(stmt)).scalar_one_or_none()
                if job is None:
                    return False

                job.status = "running"
                job.attempts += 1
                job_id = job.id
                job_type = job.job_type
                file_id = job.file_id
                await session.commit()

        # Execute claimed job in its own clean session without holding claim lock
        async with self.manager.session_factory() as session:
            job = await session.get(Job, job_id)
            if job is None:
                return False
            try:
                if job_type in ("process_file", "reanalyze") and file_id is not None:
                    await process_file_job(
                        session,
                        file_id,
                        is_sqlite=self.manager.is_sqlite,
                        thumbs_dir=self.manager.cfg.resolved_thumbs_dir,
                        force_reanalyze=(job_type == "reanalyze"),
                    )
                job.status = "completed"
                job.last_error = None
                await session.commit()
            except Exception as exc:
                logger.exception("Job %s failed: %s", job_id, exc)
                await session.rollback()
                job = await session.get(Job, job_id)
                if job is not None:
                    job.last_error = str(exc).replace("\x00", "")[:2000]
                    if job.attempts >= job.max_attempts:
                        job.status = "failed"
                    else:
                        backoff = 10 * (2 ** (job.attempts - 1))
                        job.status = "queued"
                        job.run_after = utcnow() + timedelta(seconds=backoff)
                    await session.commit()
            return True


worker = BackgroundWorker()
