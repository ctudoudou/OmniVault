from __future__ import annotations

import asyncio
import logging
from datetime import timedelta
from pathlib import Path

from sqlalchemy import delete, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.ai.router import (
    AnalysisOutput,
    PrivacyPolicyViolationError,
    analyze_image_vlm,
    analyze_text_llm,
    embed_texts,
    select_provider,
)
from app.core.config import settings
from app.db.models import FileAnalysis, FileChunk, FileRecord, FileTag, Job, Tag, WatchedRoot, utcnow
from app.db.session import DatabaseManager, db_manager
from app.pipeline.extractor import chunk_text, extract_file

logger = logging.getLogger("omnivault.worker")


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


async def _upsert_tags(session: AsyncSession, file_id: int, tag_names: list[str]) -> list[str]:
    cleaned = sorted({t.strip() for t in tag_names if t and t.strip()})
    if not cleaned:
        return []
    await session.execute(
        delete(FileTag).where(FileTag.file_id == file_id, FileTag.source == "ai")
    )
    for name in cleaned:
        tag = (await session.execute(select(Tag).where(Tag.name == name))).scalar_one_or_none()
        if tag is None:
            tag = Tag(name=name)
            session.add(tag)
            await session.flush()
        session.add(FileTag(file_id=file_id, tag_id=tag.id, source="ai", confidence=0.9))
    return cleaned


async def process_file_job(
    session: AsyncSession,
    file_id: int,
    is_sqlite: bool = True,
    thumbs_dir: Path | None = None,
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

    # 1. Local preprocessing & extraction
    ext_res = await extract_file(abs_path, file_rec.id, file_rec.category, thumbs_dir=thumbs_dir)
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

    analysis.extracted_text = ext_res.extracted_text or analysis.extracted_text
    analysis.metadata_json = ext_res.metadata or analysis.metadata_json
    file_rec.status = "extracted"
    await session.flush()

    # 2. AI multimodal understanding (optional if no provider configured)
    ai_out: AnalysisOutput | None = None
    tag_names: list[str] = []
    try:
        if file_rec.category in ("image", "video") and ext_res.thumb_path:
            vlm_provider = await select_provider(session, "vlm", root.privacy_policy)
            if vlm_provider:
                ai_out = await analyze_image_vlm(
                    vlm_provider, Path(ext_res.thumb_path), file_rec.filename, ext_res.metadata
                )
        elif ext_res.extracted_text:
            llm_provider = await select_provider(session, "llm", root.privacy_policy)
            if llm_provider:
                ai_out = await analyze_text_llm(
                    llm_provider,
                    ext_res.extracted_text,
                    file_rec.filename,
                    file_rec.category,
                    ext_res.metadata,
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
    """Async DB-backed background worker supporting pause/resume and graceful shutdown."""

    def __init__(self, manager: DatabaseManager | None = None) -> None:
        self.manager = manager or db_manager
        self._task: asyncio.Task[None] | None = None
        self._stop_event = asyncio.Event()
        self.paused = False

    def start(self) -> None:
        if self._task is None or self._task.done():
            self._stop_event.clear()
            self._task = asyncio.create_task(self._run_loop(), name="omnivault-worker")

    async def stop(self) -> None:
        self._stop_event.set()
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except asyncio.CancelledError:
                pass
            self._task = None

    async def _run_loop(self) -> None:
        logger.info("OmniVault background worker started.")
        while not self._stop_event.is_set():
            if self.paused:
                await asyncio.sleep(settings.worker_poll_interval)
                continue
            processed = await self.run_one_job()
            if not processed:
                await asyncio.sleep(settings.worker_poll_interval)

    async def run_one_job(self) -> bool:
        if self.manager.session_factory is None:
            return False

        async with self.manager.session_factory() as session:
            now = utcnow()
            stmt = (
                select(Job)
                .where(Job.status == "queued", Job.run_after <= now)
                .order_by(Job.priority.desc(), Job.id.asc())
                .limit(1)
            )
            job = (await session.execute(stmt)).scalar_one_or_none()
            if job is None:
                return False

            job.status = "running"
            job.attempts += 1
            await session.commit()

            try:
                if job.job_type == "process_file" and job.file_id is not None:
                    await process_file_job(
                        session,
                        job.file_id,
                        is_sqlite=self.manager.is_sqlite,
                        thumbs_dir=self.manager.cfg.resolved_thumbs_dir,
                    )
                job.status = "completed"
                job.last_error = None
                await session.commit()
            except Exception as exc:
                logger.exception("Job %s failed: %s", job.id, exc)
                job.last_error = str(exc)
                if job.attempts >= job.max_attempts:
                    job.status = "failed"
                else:
                    backoff = 10 * (2 ** (job.attempts - 1))
                    job.status = "queued"
                    job.run_after = utcnow() + timedelta(seconds=backoff)
                await session.commit()
            return True


worker = BackgroundWorker()
