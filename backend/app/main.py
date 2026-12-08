from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api.routes import router as api_router
from app.core.config import settings
from app.db.session import db_manager
from app.queue.worker import worker


@asynccontextmanager
async def lifespan(_app: FastAPI):
    db_manager.init_engine()
    await db_manager.create_tables()
    if settings.enable_worker:
        worker.start()
    try:
        yield
    finally:
        await worker.stop()
        await db_manager.close()


def create_app() -> FastAPI:
    app = FastAPI(
        title=settings.app_name,
        version="0.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=["*"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    app.include_router(api_router)

    # Serve built React frontend if static_dir exists (single-container production mode)
    static_dir = settings.static_dir or Path("/app/static")
    if static_dir.is_dir():
        assets_dir = static_dir / "assets"
        if assets_dir.is_dir():
            app.mount("/assets", StaticFiles(directory=assets_dir), name="assets")

        index_file = static_dir / "index.html"
        if index_file.is_file():
            @app.get("/{full_path:path}")
            async def serve_spa(full_path: str):
                if full_path.startswith("api/"):
                    return {"detail": "Not Found"}
                target = static_dir / full_path
                if full_path and target.is_file():
                    return FileResponse(target)
                return FileResponse(index_file)

    return app


app = create_app()
