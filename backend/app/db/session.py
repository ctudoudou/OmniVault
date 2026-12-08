from __future__ import annotations

from collections.abc import AsyncGenerator
from pathlib import Path

from sqlalchemy import event, text
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.core.config import Settings, settings
from app.db.models import Base


class DatabaseManager:
    """Manages SQLAlchemy async engine & dual-mode (SQLite / PostgreSQL) initialization."""

    def __init__(self, cfg: Settings) -> None:
        self.cfg = cfg
        self.engine: AsyncEngine | None = None
        self.session_factory: async_sessionmaker[AsyncSession] | None = None

    def init_engine(self) -> None:
        url = self.cfg.resolved_database_url
        is_sqlite = url.startswith("sqlite")

        if is_sqlite and ":memory:" not in url:
            self.cfg.config_dir.mkdir(parents=True, exist_ok=True)
            # Ensure parent directory of custom sqlite path exists
            raw_path = url.split("///", 1)[-1]
            if raw_path:
                Path(raw_path).parent.mkdir(parents=True, exist_ok=True)

        self.cfg.resolved_thumbs_dir.mkdir(parents=True, exist_ok=True)

        connect_args = {"timeout": 30} if is_sqlite else {}
        self.engine = create_async_engine(
            url,
            echo=self.cfg.debug,
            future=True,
            connect_args=connect_args,
        )

        if is_sqlite:
            @event.listens_for(self.engine.sync_engine, "connect")
            def _set_sqlite_pragmas(dbapi_connection, _connection_record):
                cursor = dbapi_connection.cursor()
                cursor.execute("PRAGMA journal_mode=WAL;")
                cursor.execute("PRAGMA foreign_keys=ON;")
                cursor.execute("PRAGMA synchronous=NORMAL;")
                cursor.close()

        self.session_factory = async_sessionmaker(
            bind=self.engine,
            class_=AsyncSession,
            expire_on_commit=False,
        )

    @property
    def is_sqlite(self) -> bool:
        return self.cfg.resolved_database_url.startswith("sqlite")

    async def create_tables(self) -> None:
        if self.engine is None:
            self.init_engine()
        assert self.engine is not None

        if not self.is_sqlite:
            # PostgreSQL Standard mode extensions (each in its own transaction so failure never aborts DDL)
            for ext in ("vector", "pg_trgm"):
                try:
                    async with self.engine.begin() as conn:
                        await conn.execute(text(f"CREATE EXTENSION IF NOT EXISTS {ext};"))
                except Exception:
                    pass

        async with self.engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)

            if self.is_sqlite:
                # SQLite FTS5 full-text index table
                await conn.execute(
                    text(
                        """
                        CREATE VIRTUAL TABLE IF NOT EXISTS files_fts USING fts5(
                            file_id UNINDEXED,
                            filename,
                            rel_path,
                            summary,
                            ocr_text,
                            extracted_text,
                            tags
                        );
                        """
                    )
                )

    async def close(self) -> None:
        if self.engine is not None:
            await self.engine.dispose()
            self.engine = None
            self.session_factory = None

    async def get_session(self) -> AsyncGenerator[AsyncSession, None]:
        if self.session_factory is None:
            self.init_engine()
        assert self.session_factory is not None
        async with self.session_factory() as session:
            yield session


db_manager = DatabaseManager(settings)


async def get_db() -> AsyncGenerator[AsyncSession, None]:
    async for session in db_manager.get_session():
        yield session
