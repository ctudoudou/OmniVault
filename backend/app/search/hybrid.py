from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Any

from sqlalchemy import func, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.ai.router import embed_texts, select_provider
from app.db.models import FileAnalysis, FileChunk, FileRecord, FileTag


@dataclass
class SearchHit:
    file_id: int
    root_id: int
    filename: str
    rel_path: str
    category: str
    size: int
    status: str
    has_thumb: bool
    summary: str | None = None
    ai_category: str | None = None
    tags: list[str] = field(default_factory=list)
    score: float = 0.0
    match_type: str = "lexical"  # lexical | semantic | hybrid


def _cosine_similarity(a: list[float], b: list[float]) -> float:
    if len(a) != len(b) or not a:
        return 0.0
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a))
    nb = math.sqrt(sum(y * y for y in b))
    if na == 0.0 or nb == 0.0:
        return 0.0
    return dot / (na * nb)


async def _lexical_search(
    session: AsyncSession,
    query: str,
    is_sqlite: bool,
    limit: int = 40,
) -> list[int]:
    if not query.strip():
        return []
    if is_sqlite:
        # Try FTS5 first, fall back to LIKE for CJK / substring queries
        safe_q = query.replace('"', '""').strip()
        fts_ids: list[int] = []
        try:
            rows = await session.execute(
                text(
                    "SELECT file_id FROM files_fts WHERE files_fts MATCH :q ORDER BY bm25(files_fts) LIMIT :lim"
                ),
                {"q": f'"{safe_q}"', "lim": limit},
            )
            fts_ids = [int(r[0]) for r in rows.fetchall()]
        except Exception:
            fts_ids = []

        if fts_ids:
            return fts_ids

    like_pat = f"%{query.strip()}%"
    stmt = (
        select(FileRecord.id)
        .outerjoin(FileAnalysis, FileAnalysis.file_id == FileRecord.id)
        .where(
            FileRecord.is_deleted.is_(False),
            or_(
                FileRecord.filename.ilike(like_pat),
                FileRecord.rel_path.ilike(like_pat),
                FileAnalysis.summary.ilike(like_pat),
                FileAnalysis.ocr_text.ilike(like_pat),
                FileAnalysis.extracted_text.ilike(like_pat),
            ),
        )
        .limit(limit)
    )
    return [int(r) for r in (await session.execute(stmt)).scalars().all()]


async def _semantic_search(
    session: AsyncSession,
    query: str,
    query_vector: list[float] | None = None,
    limit: int = 40,
) -> list[int]:
    vec = query_vector
    if vec is None and query.strip():
        try:
            provider = await select_provider(session, "embedding", "local_preferred")
            if provider and provider.embedding_model:
                vecs = await embed_texts(provider, [query.strip()])
                vec = vecs[0] if vecs else None
        except Exception:
            vec = None

    if not vec:
        return []

    rows = (
        await session.execute(
            select(FileChunk.file_id, FileChunk.embedding).where(FileChunk.embedding.is_not(None))
        )
    ).all()

    best_by_file: dict[int, float] = {}
    for fid, emb in rows:
        if not isinstance(emb, list):
            continue
        sim = _cosine_similarity(vec, emb)
        if sim > 0.15 and sim > best_by_file.get(fid, -1.0):
            best_by_file[fid] = sim

    ranked = sorted(best_by_file.items(), key=lambda kv: kv[1], reverse=True)
    return [fid for fid, _ in ranked[:limit]]


async def hybrid_search(
    session: AsyncSession,
    query: str = "",
    *,
    category: str | None = None,
    root_id: int | None = None,
    is_sqlite: bool = True,
    query_vector: list[float] | None = None,
    limit: int = 48,
    offset: int = 0,
) -> tuple[list[SearchHit], int]:
    rrf_k = 60.0
    scores: dict[int, float] = {}
    sources: dict[int, set[str]] = {}
    total_count = 0

    if query.strip() or query_vector is not None:
        fetch_lim = min(400, max((offset + limit) * 2, 80))
        lex_ids = await _lexical_search(session, query, is_sqlite=is_sqlite, limit=fetch_lim)
        sem_ids = await _semantic_search(
            session, query, query_vector=query_vector, limit=fetch_lim
        )

        for rank, fid in enumerate(lex_ids, start=1):
            scores[fid] = scores.get(fid, 0.0) + 1.0 / (rrf_k + rank)
            sources.setdefault(fid, set()).add("lexical")

        for rank, fid in enumerate(sem_ids, start=1):
            scores[fid] = scores.get(fid, 0.0) + 1.0 / (rrf_k + rank)
            sources.setdefault(fid, set()).add("semantic")

        if not scores:
            return [], 0

        candidate_ids = list(scores.keys())
        stmt = (
            select(FileRecord)
            .options(
                selectinload(FileRecord.analysis),
                selectinload(FileRecord.file_tags).selectinload(FileTag.tag),
            )
            .where(FileRecord.id.in_(candidate_ids), FileRecord.is_deleted.is_(False))
        )
        if category:
            stmt = stmt.where(FileRecord.category == category)
        if root_id is not None:
            stmt = stmt.where(FileRecord.root_id == root_id)
        files = (await session.execute(stmt)).scalars().all()
        total_count = len(files)
    else:
        count_stmt = select(func.count(FileRecord.id)).where(FileRecord.is_deleted.is_(False))
        stmt = (
            select(FileRecord)
            .options(
                selectinload(FileRecord.analysis),
                selectinload(FileRecord.file_tags).selectinload(FileTag.tag),
            )
            .where(FileRecord.is_deleted.is_(False))
            .order_by(FileRecord.updated_at.desc(), FileRecord.id.desc())
        )
        if category:
            count_stmt = count_stmt.where(FileRecord.category == category)
            stmt = stmt.where(FileRecord.category == category)
        if root_id is not None:
            count_stmt = count_stmt.where(FileRecord.root_id == root_id)
            stmt = stmt.where(FileRecord.root_id == root_id)

        total_count = int((await session.execute(count_stmt)).scalar() or 0)
        files = (await session.execute(stmt.offset(offset).limit(limit))).scalars().all()

    hits: list[SearchHit] = []
    for f in files:
        srcs = sources.get(f.id, set())
        if len(srcs) == 2:
            mtype = "hybrid"
        elif "semantic" in srcs:
            mtype = "semantic"
        else:
            mtype = "lexical"

        hits.append(
            SearchHit(
                file_id=f.id,
                root_id=f.root_id,
                filename=f.filename,
                rel_path=f.rel_path,
                category=f.category,
                size=f.size,
                status=f.status,
                has_thumb=bool(f.thumb_path),
                summary=f.analysis.summary if f.analysis else None,
                ai_category=f.analysis.ai_category if f.analysis else None,
                tags=[ft.tag.name for ft in f.file_tags if ft.tag],
                score=round(scores.get(f.id, 0.0), 5),
                match_type=mtype,
            )
        )

    if query.strip() or query_vector is not None:
        hits.sort(key=lambda h: h.score, reverse=True)
        return hits[offset : offset + limit], total_count
    return hits, total_count
