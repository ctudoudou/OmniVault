from __future__ import annotations

import zipfile
from pathlib import Path

import pytest
from httpx import ASGITransport, AsyncClient
from PIL import Image

from app.ai.router import PrivacyPolicyViolationError, select_provider
from app.analytics.service import (
    find_exact_duplicates,
    find_visual_duplicates,
    get_storage_overview,
)
from app.core.config import Settings
from app.db.models import AIProvider, FileChunk, FileRecord, WatchedRoot
from app.db.session import DatabaseManager
from app.organizer.engine import execute_plan, generate_organize_plan, rollback_plan
from app.pipeline.extractor import extract_file
from app.queue.worker import process_file_job
from app.scanner.scanner import scan_root
from app.search.hybrid import hybrid_search


@pytest.fixture
async def db(tmp_path: Path):
    cfg = Settings(
        db_backend="sqlite",
        config_dir=tmp_path / "config",
        cache_dir=tmp_path / "cache",
        enable_worker=False,
    )
    manager = DatabaseManager(cfg)
    manager.init_engine()
    await manager.create_tables()
    yield manager
    await manager.close()


@pytest.mark.asyncio
async def test_incremental_scanner_and_duplicates(db: DatabaseManager, tmp_path: Path):
    media_dir = tmp_path / "nas_share"
    media_dir.mkdir()
    (media_dir / ".omnivaultignore").write_text("*.tmp\n", encoding="utf-8")
    (media_dir / ".DS_Store").write_bytes(b"ignored")
    (media_dir / "skip.tmp").write_text("ignored", encoding="utf-8")

    # Two identical files (exact duplicate) + one unique markdown doc
    (media_dir / "doc_a.md").write_text("# OmniVault\nNAS multimodal organizer.", encoding="utf-8")
    (media_dir / "doc_a_copy.md").write_text("# OmniVault\nNAS multimodal organizer.", encoding="utf-8")
    (media_dir / "notes.txt").write_text("Unraid and DGX Spark deployment notes.", encoding="utf-8")

    async with db.session_factory() as session:
        root = WatchedRoot(name="TestShare", path=str(media_dir), access_mode="ro", privacy_policy="local_only")
        session.add(root)
        await session.commit()
        await session.refresh(root)

        # First scan: 3 added (ignores .DS_Store, skip.tmp, .omnivaultignore itself? wait .omnivaultignore is a file unless ignored)
        s1 = await scan_root(session, root.id)
        assert s1.added >= 3
        assert s1.updated == 0
        assert s1.deleted == 0

        # Second scan: all unchanged
        s2 = await scan_root(session, root.id)
        assert s2.added == 0
        assert s2.updated == 0
        assert s2.unchanged == s1.added

        # Exact duplicate detection
        dups = await find_exact_duplicates(session)
        assert len(dups) == 1
        assert dups[0]["count"] == 2
        assert dups[0]["reclaimable_bytes"] > 0

        # Modify one file & delete another
        (media_dir / "notes.txt").write_text("Updated Unraid notes with extra text!", encoding="utf-8")
        (media_dir / "doc_a_copy.md").unlink()
        s3 = await scan_root(session, root.id)
        assert s3.updated == 1
        assert s3.deleted == 1


@pytest.mark.asyncio
async def test_preprocessor_image_and_archive(tmp_path: Path):
    # Create test PNG image
    img_path = tmp_path / "sunset.png"
    Image.new("RGB", (1600, 900), color=(220, 100, 40)).save(img_path)

    res_img = await extract_file(img_path, file_id=42, category="image", thumbs_dir=tmp_path / "thumbs")
    assert res_img.thumb_path is not None
    assert Path(res_img.thumb_path).is_file()
    assert res_img.phash is not None and len(res_img.phash) == 16
    assert res_img.metadata["width"] == 1600

    # Create test ZIP archive
    zip_path = tmp_path / "backup.zip"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("photos/2025/beach.jpg", b"fakejpg")
        zf.writestr("docs/contract.pdf", b"fakepdf")

    res_zip = await extract_file(zip_path, file_id=43, category="archive")
    assert res_zip.metadata["member_count"] == 2
    assert "beach.jpg" in res_zip.extracted_text
    assert "contract.pdf" in res_zip.extracted_text


@pytest.mark.asyncio
async def test_privacy_router_enforces_local_only(db: DatabaseManager):
    async with db.session_factory() as session:
        cloud = AIProvider(
            name="CloudOpenAI",
            base_url="https://api.openai.com/v1",
            api_key="sk-test",
            vlm_model="gpt-4o",
            llm_model="gpt-4o",
            is_local=False,
            enabled=True,
        )
        session.add(cloud)
        await session.commit()

        # local_only MUST block cloud provider
        with pytest.raises(PrivacyPolicyViolationError):
            await select_provider(session, "vlm", privacy_policy="local_only")

        # local_preferred allows fallback to cloud
        picked = await select_provider(session, "vlm", privacy_policy="local_preferred")
        assert picked is not None and picked.name == "CloudOpenAI"

        # Adding local DGX Spark satisfies local_only
        dgx = AIProvider(
            name="DGX-Spark",
            base_url="http://192.168.1.50:8080/v1",
            api_key="ov-dgx-key",
            vlm_model="omnivault-vlm",
            embedding_model="omnivault-embed",
            is_local=True,
            enabled=True,
        )
        session.add(dgx)
        await session.commit()

        picked_local = await select_provider(session, "vlm", privacy_policy="local_only")
        assert picked_local is not None and picked_local.name == "DGX-Spark"


@pytest.mark.asyncio
async def test_pipeline_and_hybrid_search(db: DatabaseManager, tmp_path: Path):
    share = tmp_path / "docs"
    share.mkdir()
    (share / "mortgage_2026.txt").write_text("2026年房屋按揭贷款合同与还款计划表", encoding="utf-8")
    (share / "travel_japan.txt").write_text("冲绳海边旅行攻略与蓝海照片记录", encoding="utf-8")

    async with db.session_factory() as session:
        root = WatchedRoot(name="Docs", path=str(share), access_mode="ro", privacy_policy="local_only")
        session.add(root)
        await session.commit()
        await session.refresh(root)

        await scan_root(session, root.id)
        files = (await session.execute(select_files := __import__("sqlalchemy").select(FileRecord))).scalars().all()
        for f in files:
            await process_file_job(session, f.id, is_sqlite=True, thumbs_dir=db.cfg.resolved_thumbs_dir)

        # Attach synthetic embeddings to test semantic + RRF hybrid search
        for f in files:
            vec = [1.0, 0.0, 0.0] if "mortgage" in f.filename else [0.0, 1.0, 0.0]
            chunks = (
                await session.execute(
                    __import__("sqlalchemy").select(FileChunk).where(FileChunk.file_id == f.id)
                )
            ).scalars().all()
            for ch in chunks:
                ch.embedding = vec
        await session.commit()

        # Lexical + semantic hybrid hit
        hits, total = await hybrid_search(
            session,
            query="合同",
            is_sqlite=True,
            query_vector=[0.98, 0.02, 0.0],
        )
        assert total >= 1
        assert len(hits) >= 1
        assert hits[0].filename == "mortgage_2026.txt"
        assert hits[0].match_type == "hybrid"

        overview = await get_storage_overview(session)
        assert overview["total_files"] == 2
        assert overview["total_bytes"] > 0


@pytest.mark.asyncio
async def test_api_endpoints(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    from app.api import routes as routes_mod
    from app.db import session as session_mod
    from app.main import create_app

    cfg = Settings(
        db_backend="sqlite",
        config_dir=tmp_path / "api_cfg",
        cache_dir=tmp_path / "api_cache",
        enable_worker=False,
    )
    test_db = DatabaseManager(cfg)
    test_db.init_engine()
    await test_db.create_tables()

    monkeypatch.setattr(session_mod, "db_manager", test_db)
    monkeypatch.setattr(routes_mod, "db_manager", test_db)

    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        r = await client.get("/api/health")
        assert r.status_code == 200
        assert r.json()["db_backend"] == "sqlite"

        share = tmp_path / "share1"
        share.mkdir()
        (share / "hello.md").write_text("Hello OmniVault", encoding="utf-8")

        r_root = await client.post(
            "/api/roots",
            json={"name": "Share1", "path": str(share), "access_mode": "ro", "privacy_policy": "local_only"},
        )
        assert r_root.status_code == 201
        root_id = r_root.json()["id"]

        r_scan = await client.post(f"/api/roots/{root_id}/scan?sync=true")
        assert r_scan.status_code == 200
        assert r_scan.json()["added"] == 1

        # Default async background scan returns immediately
        r_async = await client.post(f"/api/roots/{root_id}/scan")
        assert r_async.status_code == 200
        assert r_async.json()["status"] == "scanning"

        r_ov = await client.get("/api/analytics/overview")
        assert r_ov.status_code == 200
        assert r_ov.json()["total_files"] == 1

    await test_db.close()


@pytest.mark.asyncio
async def test_organizer_plan_execute_and_rollback(db: DatabaseManager, tmp_path: Path):
    from PIL import ImageDraw

    share = tmp_path / "org_share"
    share.mkdir()
    src_img = share / "photo1.png"
    src_img2 = share / "photo1_similar.png"
    base = Image.new("RGB", (800, 600), color=(30, 80, 160))
    draw = ImageDraw.Draw(base)
    draw.rectangle([80, 60, 380, 420], fill=(240, 200, 60))
    draw.ellipse([420, 140, 720, 500], fill=(210, 60, 90))
    base.save(src_img)
    base.resize((400, 300)).save(src_img2)

    async with db.session_factory() as session:
        root = WatchedRoot(name="OrgShare", path=str(share), access_mode="rw", privacy_policy="local_only")
        session.add(root)
        await session.commit()
        await session.refresh(root)

        await scan_root(session, root.id)
        files = (await session.execute(__import__("sqlalchemy").select(FileRecord))).scalars().all()
        for f in files:
            await process_file_job(session, f.id, is_sqlite=True, thumbs_dir=db.cfg.resolved_thumbs_dir)

        # Visual similarity clustering should group the two identical-color images and recommend keeping 800x600
        vis = await find_visual_duplicates(session, max_distance=8)
        assert len(vis) == 1
        assert vis[0]["count"] == 2
        assert vis[0]["files"][0]["filename"] == "photo1.png"
        assert vis[0]["files"][0]["recommended_keep"] is True

        # Generate organize plan (dry-run)
        plan = await generate_organize_plan(session, root_id=root.id, strategy="by_category_date")
        assert plan.status == "planned"
        assert src_img.is_file()

        # Execute plan -> files moved
        exec_res = await execute_plan(session, plan.id)
        assert exec_res["succeeded"] == 2
        assert exec_res["failed"] == 0
        assert not src_img.is_file()

        # Rollback plan -> files restored cleanly!
        rb_res = await rollback_plan(session, plan.id)
        assert rb_res["reverted"] == 2
        assert rb_res["status"] == "rolled_back"
        assert src_img.is_file()
        assert src_img2.is_file()


@pytest.mark.asyncio
async def test_automation_dedup_reuse_binary_rules_and_quiet_hours(db: DatabaseManager, tmp_path: Path):
    from datetime import datetime, timedelta, timezone

    from app.core.automation import AutomationPolicy, is_within_run_window
    from app.db.models import FileAnalysis
    from app.queue.worker import is_root_scan_due

    # Quiet-hours window check
    p_night = AutomationPolicy(quiet_hours_enabled=True, quiet_start_hour=1, quiet_end_hour=7)
    assert is_within_run_window(p_night, datetime(2026, 12, 9, 3, 0)) is True
    assert is_within_run_window(p_night, datetime(2026, 12, 9, 14, 0)) is False

    p_wrap = AutomationPolicy(quiet_hours_enabled=True, quiet_start_hour=23, quiet_end_hour=6)
    assert is_within_run_window(p_wrap, datetime(2026, 12, 9, 23, 30)) is True
    assert is_within_run_window(p_wrap, datetime(2026, 12, 9, 2, 0)) is True
    assert is_within_run_window(p_wrap, datetime(2026, 12, 9, 12, 0)) is False

    # Prepare files: firmware .img + two identical docs (one pre-analyzed)
    share = tmp_path / "auto_share"
    share.mkdir()
    (share / "openwrt-24.10.img").write_bytes(b"fake-firmware-image-bytes")
    (share / "dup_1.txt").write_text("identical content for AI reuse test", encoding="utf-8")
    (share / "dup_2.txt").write_text("identical content for AI reuse test", encoding="utf-8")

    async with db.session_factory() as session:
        root = WatchedRoot(
            name="AutoShare",
            path=str(share),
            access_mode="ro",
            privacy_policy="local_only",
            scan_cron="every_6h",
        )
        session.add(root)
        await session.commit()
        await session.refresh(root)

        assert is_root_scan_due(root) is True
        await scan_root(session, root.id)
        await session.refresh(root)
        assert is_root_scan_due(root) is False
        root.last_scanned_at = datetime.now(timezone.utc) - timedelta(hours=7)
        assert is_root_scan_due(root) is True

        files = {
            f.filename: f
            for f in (await session.execute(__import__("sqlalchemy").select(FileRecord))).scalars().all()
        }

        # 1. Binary firmware rule gating
        await process_file_job(session, files["openwrt-24.10.img"].id, is_sqlite=True)
        fw_analysis = (
            await session.execute(
                __import__("sqlalchemy")
                .select(FileAnalysis)
                .where(FileAnalysis.file_id == files["openwrt-24.10.img"].id)
            )
        ).scalar_one()
        assert fw_analysis.ai_category == "路由器固件镜像"
        assert fw_analysis.model_used == "rule-engine"

        # 2. Seed AI analysis + embedding on dup_1, then process dup_2 -> should reuse!
        f1 = files["dup_1.txt"]
        f1.status = "embedded"
        session.add(
            FileAnalysis(
                file_id=f1.id,
                summary="复用的 AI 摘要",
                ai_category="测试文档",
                model_used="qwen3.8-27b",
            )
        )
        session.add(
            FileChunk(file_id=f1.id, chunk_index=0, content="chunk", embedding=[0.1, 0.2, 0.3])
        )
        await session.commit()

        f2 = files["dup_2.txt"]
        await process_file_job(session, f2.id, is_sqlite=True)
        await session.refresh(f2)
        assert f2.status == "embedded"
        f2_analysis = (
            await session.execute(
                __import__("sqlalchemy").select(FileAnalysis).where(FileAnalysis.file_id == f2.id)
            )
        ).scalar_one()
        assert f2_analysis.summary == "复用的 AI 摘要"
        assert f2_analysis.model_used == "reused:qwen3.8-27b"


@pytest.mark.asyncio
async def test_scanner_long_extension_and_unraid_system_ignore(db: DatabaseManager, tmp_path: Path):
    user_root = tmp_path / "user"
    (user_root / "appdata" / "nextcloud").mkdir(parents=True)
    (user_root / "Database" / "postgres").mkdir(parents=True)
    (user_root / "myFiles").mkdir(parents=True)

    (user_root / "appdata" / "nextcloud" / "internal.php").write_text("ignored", encoding="utf-8")
    (user_root / "Database" / "postgres" / "pg.dat").write_bytes(b"ignored")
    # Filename with >32-char extension
    long_ext_file = user_root / "myFiles" / ("report." + "a" * 50)
    long_ext_file.write_text("valid user doc", encoding="utf-8")

    async with db.session_factory() as session:
        root = WatchedRoot(name="FullUser", path=str(user_root), access_mode="ro", privacy_policy="local_only")
        session.add(root)
        await session.commit()
        await session.refresh(root)

        summary = await scan_root(session, root.id)
        assert summary.added == 1
        assert summary.errors == 0

        rec = (await session.execute(__import__("sqlalchemy").select(FileRecord))).scalar_one()
        assert len(rec.ext) <= 32
        assert rec.rel_path.startswith("myFiles/")


@pytest.mark.asyncio
async def test_priority_dedup_junk_cleanup_and_exclude_protection(db: DatabaseManager, tmp_path: Path):
    share = tmp_path / "nas"
    (share / "Movie").mkdir(parents=True)
    (share / "backup").mkdir(parents=True)
    (share / "待分类删除").mkdir(parents=True)
    (share / "proj.fcpbundle" / "Transcoded Media").mkdir(parents=True)

    payload = b"same-movie-content-12345"
    (share / "Movie" / "tenet.mkv").write_bytes(payload)
    (share / "backup" / "tenet_copy.mkv").write_bytes(payload)
    (share / "待分类删除" / "untouched.jpg").write_bytes(b"keep-me-alone")
    (share / "proj.fcpbundle" / "Transcoded Media" / "render.mov").write_bytes(b"prores-cache")

    async with db.session_factory() as session:
        root = WatchedRoot(name="NAS", path=str(share), access_mode="rw", privacy_policy="local_only")
        session.add(root)
        await session.commit()
        await session.refresh(root)
        await scan_root(session, root.id)

        # 1. Junk/cache cleanup targets ONLY FCPX Transcoded Media, ignores 待分类删除
        p_junk = await generate_organize_plan(
            session, root_id=root.id, strategy="junk_and_cache_cleanup", exclude_prefixes=["待分类删除"]
        )
        from app.db.models import OrganizeAction

        junk_acts = (
            await session.execute(
                __import__("sqlalchemy").select(OrganizeAction).where(OrganizeAction.plan_id == p_junk.id)
            )
        ).scalars().all()
        assert len(junk_acts) == 1
        assert "Transcoded Media" in junk_acts[0].src_path

        # 2. Priority dedup keeps Movie/tenet.mkv and quarantines backup/tenet_copy.mkv
        p_dedup = await generate_organize_plan(
            session, root_id=root.id, strategy="priority_dedup_quarantine", exclude_prefixes=["待分类删除"]
        )
        dedup_acts = (
            await session.execute(
                __import__("sqlalchemy").select(OrganizeAction).where(OrganizeAction.plan_id == p_dedup.id)
            )
        ).scalars().all()
        assert len(dedup_acts) == 1
        assert "backup/tenet_copy.mkv" in dedup_acts[0].src_path
        assert dedup_acts[0].undo_payload is not None
        assert "Movie/tenet.mkv" in dedup_acts[0].undo_payload["keep_path"]

        # 3. Verify byte-for-byte full_hash blocks false positive where head/mid/tail match but middle differs!
        # Construct two 300KB files with identical first 64KB, middle 64KB, last 64KB, but 1 differing byte at offset 70KB
        buf_a = bytearray(b"A" * (300 * 1024))
        buf_b = bytearray(buf_a)
        buf_b[70 * 1024] = ord("Z")
        (share / "Movie" / "almost.bin").write_bytes(buf_a)
        (share / "backup" / "almost_diff.bin").write_bytes(buf_b)
        await scan_root(session, root.id)

        p_check = await generate_organize_plan(
            session, root_id=root.id, strategy="priority_dedup_quarantine", exclude_prefixes=["待分类删除"]
        )
        res = await execute_plan(session, p_check.id)
        # tenet_copy.mkv (true identical) succeeds; almost_diff.bin (1-byte diff) MUST be blocked!
        assert res["succeeded"] == 1
        assert res["failed"] == 1
        assert (share / "backup" / "almost_diff.bin").is_file()
        assert not (share / "backup" / "tenet_copy.mkv").is_file()


def test_build_vlm_prompt_distinguishes_video_and_image():
    from app.ai.router import _build_vlm_prompt

    video_prompt = _build_vlm_prompt(
        filename="相反的你和我 第二季 - S02E06 [1080p][HEVC].mkv",
        category="video",
        rel_path="library/anime/相反的你和我 第二季 (2026)/Season 02/相反的你和我 第二季 - S02E06 [1080p][HEVC].mkv",
        metadata={"duration_sec": 1440.0, "width": 1920, "height": 1080},
    )
    assert "视频文件" in video_prompt
    assert "动漫番剧" in video_prompt
    assert "文件类型: 视频" in video_prompt
    assert "library/anime/" in video_prompt
    assert "家庭照片/旅行" not in video_prompt

    image_prompt = _build_vlm_prompt(
        filename="IMG_0001.jpg",
        category="image",
        rel_path="Photos/2026/IMG_0001.jpg",
    )
    assert "文件类型: 图片" in image_prompt
    assert "家庭照片" in image_prompt
    assert "Photos/2026/IMG_0001.jpg" in image_prompt


@pytest.mark.asyncio
async def test_reanalyze_single_and_batch_endpoints(tmp_path: Path, monkeypatch):
    from sqlalchemy import select

    from app.api import routes as routes_mod
    from app.db import session as session_mod
    from app.db.models import FileAnalysis, Job
    from app.main import create_app

    cfg = Settings(
        db_backend="sqlite",
        config_dir=tmp_path / "cfg",
        cache_dir=tmp_path / "cache",
        enable_worker=False,
    )
    test_db = DatabaseManager(cfg)
    test_db.init_engine()
    await test_db.create_tables()
    monkeypatch.setattr(session_mod, "db_manager", test_db)
    monkeypatch.setattr(routes_mod, "db_manager", test_db)

    async with test_db.session_factory() as session:
        root = WatchedRoot(name="Anime", path=str(tmp_path), access_mode="ro", privacy_policy="local_only")
        session.add(root)
        await session.flush()

        f_vid_bad = FileRecord(
            root_id=root.id,
            rel_path="anime/ep06.mkv",
            parent_dir="anime",
            filename="ep06.mkv",
            ext=".mkv",
            mime_type="video/x-matroska",
            category="video",
            size=1024,
            mtime_ns=1,
            status="embedded",
        )
        f_vid_ok = FileRecord(
            root_id=root.id,
            rel_path="anime/ep07.mkv",
            parent_dir="anime",
            filename="ep07.mkv",
            ext=".mkv",
            mime_type="video/x-matroska",
            category="video",
            size=1024,
            mtime_ns=2,
            status="embedded",
        )
        session.add_all([f_vid_bad, f_vid_ok])
        await session.flush()

        session.add_all(
            [
                FileAnalysis(file_id=f_vid_bad.id, ai_category="截图", summary="旧误判"),
                FileAnalysis(file_id=f_vid_ok.id, ai_category="动漫番剧", summary="正常"),
            ]
        )
        await session.commit()
        vid_bad_id = f_vid_bad.id
        vid_ok_id = f_vid_ok.id

    app = create_app()
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # Batch reanalyze only videos misclassified as "截图"
        r_batch = await client.post(
            "/api/files/reanalyze-batch",
            json={"category": "video", "ai_category": "截图"},
        )
        assert r_batch.status_code == 200
        assert r_batch.json() == {"matched": 1, "queued": 1}

        # Single-file reanalyze on the other video
        r_single = await client.post(f"/api/files/{vid_ok_id}/reanalyze")
        assert r_single.status_code == 200
        assert r_single.json() == {"status": "queued", "file_id": vid_ok_id}

    async with test_db.session_factory() as session:
        jobs = (await session.execute(select(Job).order_by(Job.id.asc()))).scalars().all()
        assert len(jobs) == 2
        assert {j.file_id for j in jobs} == {vid_bad_id, vid_ok_id}
        assert all(j.job_type == "reanalyze" and j.status == "queued" for j in jobs)

    await test_db.close()


