from pathlib import Path
from typing import Literal

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_prefix="OMNIVAULT_",
        env_file=".env",
        extra="ignore",
    )

    app_name: str = "OmniVault"
    debug: bool = False

    # Dual deployment mode: "sqlite" (Lite single-container) or "postgres" (Standard Compose)
    db_backend: Literal["sqlite", "postgres"] = "sqlite"
    database_url: str | None = None

    # Paths (on Unraid, mount /config -> /mnt/cache/appdata/omnivault)
    config_dir: Path = Path("/config")
    cache_dir: Path | None = None
    static_dir: Path | None = None

    # Worker settings
    enable_worker: bool = True
    worker_poll_interval: float = 1.5
    worker_concurrency: int = 2

    # Preprocessing settings
    thumbnail_max_edge: int = 1024
    max_text_extract_bytes: int = 2 * 1024 * 1024  # 2MB
    chunk_size: int = 800
    chunk_overlap: int = 120

    # HTTP / AI timeout
    ai_timeout_seconds: float = 120.0

    @property
    def resolved_cache_dir(self) -> Path:
        return self.cache_dir or (self.config_dir / "cache")

    @property
    def resolved_thumbs_dir(self) -> Path:
        return self.resolved_cache_dir / "thumbs"

    @property
    def resolved_database_url(self) -> str:
        if self.database_url:
            return self.database_url
        if self.db_backend == "sqlite":
            db_path = self.config_dir / "omnivault.db"
            return f"sqlite+aiosqlite:///{db_path}"
        return "postgresql+asyncpg://omnivault:omnivault@postgres:5432/omnivault"


settings = Settings()
