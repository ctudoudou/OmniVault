from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    JSON,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


def utcnow() -> datetime:
    return datetime.now(timezone.utc)


class Base(DeclarativeBase):
    pass


class WatchedRoot(Base):
    __tablename__ = "watched_roots"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    path: Mapped[str] = mapped_column(String(1024), unique=True, nullable=False)
    access_mode: Mapped[str] = mapped_column(String(8), default="ro", nullable=False)  # ro | rw
    privacy_policy: Mapped[str] = mapped_column(
        String(32), default="local_only", nullable=False
    )  # local_only | local_preferred | cloud_preferred
    scan_cron: Mapped[str | None] = mapped_column(String(64), nullable=True)
    watch_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    last_scanned_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)

    files: Mapped[list[FileRecord]] = relationship(
        back_populates="root", cascade="all, delete-orphan"
    )


class FileRecord(Base):
    __tablename__ = "files"
    __table_args__ = (
        UniqueConstraint("root_id", "rel_path", name="uq_root_rel_path"),
        Index("ix_files_category", "category"),
        Index("ix_files_fast_hash_size", "size", "fast_hash"),
        Index("ix_files_full_hash", "full_hash"),
        Index("ix_files_status", "status"),
    )

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    root_id: Mapped[int] = mapped_column(
        ForeignKey("watched_roots.id", ondelete="CASCADE"), nullable=False
    )
    rel_path: Mapped[str] = mapped_column(String(2048), nullable=False)
    parent_dir: Mapped[str] = mapped_column(String(2048), nullable=False)
    filename: Mapped[str] = mapped_column(String(512), nullable=False)
    ext: Mapped[str] = mapped_column(String(32), default="", nullable=False)
    mime_type: Mapped[str] = mapped_column(String(128), default="application/octet-stream")
    category: Mapped[str] = mapped_column(String(32), default="other", nullable=False)
    size: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    inode: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    mtime_ns: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    fast_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    full_hash: Mapped[str | None] = mapped_column(String(64), nullable=True)
    phash: Mapped[str | None] = mapped_column(String(32), nullable=True)
    thumb_path: Mapped[str | None] = mapped_column(String(1024), nullable=True)
    # pending | extracted | analyzed | embedded | error
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )

    root: Mapped[WatchedRoot] = relationship(back_populates="files")
    analysis: Mapped[FileAnalysis | None] = relationship(
        back_populates="file", uselist=False, cascade="all, delete-orphan"
    )
    chunks: Mapped[list[FileChunk]] = relationship(
        back_populates="file", cascade="all, delete-orphan"
    )
    file_tags: Mapped[list[FileTag]] = relationship(
        back_populates="file", cascade="all, delete-orphan"
    )


class FileAnalysis(Base):
    __tablename__ = "file_analyses"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    file_id: Mapped[int] = mapped_column(
        ForeignKey("files.id", ondelete="CASCADE"), unique=True, nullable=False
    )
    summary: Mapped[str | None] = mapped_column(Text, nullable=True)
    extracted_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    ocr_text: Mapped[str | None] = mapped_column(Text, nullable=True)
    transcript: Mapped[str | None] = mapped_column(Text, nullable=True)
    metadata_json: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)
    ai_category: Mapped[str | None] = mapped_column(String(128), nullable=True)
    suggested_name: Mapped[str | None] = mapped_column(String(512), nullable=True)
    model_used: Mapped[str | None] = mapped_column(String(128), nullable=True)
    analyzed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    file: Mapped[FileRecord] = relationship(back_populates="analysis")


class FileChunk(Base):
    __tablename__ = "file_chunks"
    __table_args__ = (Index("ix_file_chunks_file_id", "file_id"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    file_id: Mapped[int] = mapped_column(
        ForeignKey("files.id", ondelete="CASCADE"), nullable=False
    )
    chunk_index: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    # Portable vector storage (works in both SQLite Lite and PostgreSQL Standard)
    embedding: Mapped[list[float] | None] = mapped_column(JSON, nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(String(128), nullable=True)

    file: Mapped[FileRecord] = relationship(back_populates="chunks")


class Tag(Base):
    __tablename__ = "tags"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(128), unique=True, nullable=False)

    file_tags: Mapped[list[FileTag]] = relationship(
        back_populates="tag", cascade="all, delete-orphan"
    )


class FileTag(Base):
    __tablename__ = "file_tags"
    __table_args__ = (UniqueConstraint("file_id", "tag_id", name="uq_file_tag"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    file_id: Mapped[int] = mapped_column(
        ForeignKey("files.id", ondelete="CASCADE"), nullable=False
    )
    tag_id: Mapped[int] = mapped_column(ForeignKey("tags.id", ondelete="CASCADE"), nullable=False)
    source: Mapped[str] = mapped_column(String(16), default="ai", nullable=False)  # ai | user | rule
    confidence: Mapped[float] = mapped_column(Float, default=1.0, nullable=False)

    file: Mapped[FileRecord] = relationship(back_populates="file_tags")
    tag: Mapped[Tag] = relationship(back_populates="file_tags")


class Job(Base):
    __tablename__ = "jobs"
    __table_args__ = (Index("ix_jobs_status_priority", "status", "priority", "run_after"),)

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    # process_file | scan_root | compute_full_hash
    job_type: Mapped[str] = mapped_column(String(64), nullable=False)
    file_id: Mapped[int | None] = mapped_column(
        ForeignKey("files.id", ondelete="CASCADE"), nullable=True
    )
    root_id: Mapped[int | None] = mapped_column(
        ForeignKey("watched_roots.id", ondelete="CASCADE"), nullable=True
    )
    # Higher number = higher priority (100=critical, 50=high, 20=normal, 10=low)
    priority: Mapped[int] = mapped_column(Integer, default=20, nullable=False)
    # queued | running | completed | failed
    status: Mapped[str] = mapped_column(String(24), default="queued", nullable=False)
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    run_after: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    last_error: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )


class AIProvider(Base):
    __tablename__ = "ai_providers"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    name: Mapped[str] = mapped_column(String(120), unique=True, nullable=False)
    base_url: Mapped[str] = mapped_column(String(512), nullable=False)
    api_key: Mapped[str] = mapped_column(String(512), default="", nullable=False)
    vlm_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    llm_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    embedding_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    asr_model: Mapped[str | None] = mapped_column(String(128), nullable=True)
    is_local: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    max_concurrency: Mapped[int] = mapped_column(Integer, default=2, nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)


class OrganizePlan(Base):
    __tablename__ = "organize_plans"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    title: Mapped[str] = mapped_column(String(256), nullable=False)
    # draft | planned | approved | executing | completed | partial_failed | rolled_back | cancelled
    status: Mapped[str] = mapped_column(String(32), default="draft", nullable=False)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), default=utcnow)
    executed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    actions: Mapped[list[OrganizeAction]] = relationship(
        back_populates="plan", cascade="all, delete-orphan"
    )


class OrganizeAction(Base):
    __tablename__ = "organize_actions"

    id: Mapped[int] = mapped_column(Integer, primary_key=True, autoincrement=True)
    plan_id: Mapped[int] = mapped_column(
        ForeignKey("organize_plans.id", ondelete="CASCADE"), nullable=False
    )
    action_type: Mapped[str] = mapped_column(String(32), nullable=False)  # move | rename | quarantine | hardlink
    src_path: Mapped[str] = mapped_column(String(2048), nullable=False)
    dst_path: Mapped[str | None] = mapped_column(String(2048), nullable=True)
    expected_size: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    expected_mtime_ns: Mapped[int] = mapped_column(BigInteger, default=0, nullable=False)
    status: Mapped[str] = mapped_column(String(32), default="pending", nullable=False)
    undo_payload: Mapped[dict[str, Any] | None] = mapped_column(JSON, nullable=True)

    plan: Mapped[OrganizePlan] = relationship(back_populates="actions")


class SystemSetting(Base):
    __tablename__ = "system_settings"

    key: Mapped[str] = mapped_column(String(128), primary_key=True)
    value_json: Mapped[dict[str, Any]] = mapped_column(JSON, nullable=False)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), default=utcnow, onupdate=utcnow
    )
