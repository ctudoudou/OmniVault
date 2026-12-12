from __future__ import annotations

import asyncio
import json
import shutil
import subprocess
import tarfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from PIL import ExifTags, Image, ImageOps

from app.core.config import settings


@dataclass
class ExtractionResult:
    extracted_text: str = ""
    thumb_path: str | None = None
    phash: str | None = None
    metadata: dict[str, Any] = field(default_factory=dict)


def compute_dhash(img: Image.Image, hash_size: int = 8) -> str:
    """Compute a 64-bit difference hash (dHash) using Pillow only."""
    gray = img.convert("L").resize((hash_size + 1, hash_size), Image.Resampling.LANCZOS)
    pixels = list(gray.tobytes())
    bits = 0
    for row in range(hash_size):
        row_start = row * (hash_size + 1)
        for col in range(hash_size):
            bits = (bits << 1) | int(pixels[row_start + col] > pixels[row_start + col + 1])
    return f"{bits:016x}"


def _extract_image(file_path: Path, file_id: int, thumbs_dir: Path, max_edge: int) -> ExtractionResult:
    res = ExtractionResult()
    with Image.open(file_path) as img:
        img = ImageOps.exif_transpose(img)
        res.metadata["width"], res.metadata["height"] = img.size
        res.metadata["format"] = img.format

        # Extract basic EXIF fields safely
        try:
            raw_exif = img.getexif()
            if raw_exif:
                exif_clean: dict[str, Any] = {}
                for tag_id, val in raw_exif.items():
                    tag_name = ExifTags.TAGS.get(tag_id, str(tag_id))
                    if tag_name in ("Make", "Model", "DateTimeOriginal", "DateTime", "LensModel", "Software"):
                        exif_clean[tag_name] = str(val)
                if exif_clean:
                    res.metadata["exif"] = exif_clean
        except Exception:
            pass

        res.phash = compute_dhash(img)

        # Generate compact WebP proxy thumbnail for VLM & Web UI
        thumbs_dir.mkdir(parents=True, exist_ok=True)
        thumb_file = thumbs_dir / f"{file_id}.webp"
        rgb = img.convert("RGB")
        rgb.thumbnail((max_edge, max_edge), Image.Resampling.LANCZOS)
        rgb.save(thumb_file, format="WEBP", quality=82, method=4)
        res.thumb_path = str(thumb_file)
    return res


def _extract_pdf(file_path: Path, max_bytes: int) -> ExtractionResult:
    from pypdf import PdfReader

    res = ExtractionResult()
    reader = PdfReader(str(file_path))
    res.metadata["page_count"] = len(reader.pages)
    if reader.metadata:
        for key in ("/Title", "/Author", "/Subject"):
            val = reader.metadata.get(key)
            if val:
                res.metadata[key.lstrip("/").lower()] = str(val)

    parts: list[str] = []
    total_len = 0
    for idx, page in enumerate(reader.pages[:80]):
        txt = (page.extract_text() or "").strip()
        if txt:
            parts.append(f"[Page {idx + 1}]\n{txt}")
            total_len += len(txt)
            if total_len >= max_bytes // 2:
                break
    res.extracted_text = "\n\n".join(parts)
    return res


def _extract_docx(file_path: Path) -> ExtractionResult:
    import docx

    res = ExtractionResult()
    doc = docx.Document(str(file_path))
    lines = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
    res.metadata["paragraph_count"] = len(lines)
    res.extracted_text = "\n".join(lines)
    return res


def _extract_xlsx(file_path: Path) -> ExtractionResult:
    import openpyxl

    res = ExtractionResult()
    wb = openpyxl.load_workbook(str(file_path), read_only=True, data_only=True)
    res.metadata["sheets"] = wb.sheetnames
    lines: list[str] = []
    for name in wb.sheetnames[:10]:
        ws = wb[name]
        lines.append(f"## Sheet: {name}")
        for row_idx, row in enumerate(ws.iter_rows(values_only=True)):
            if row_idx >= 100:
                break
            vals = [str(c) for c in row if c is not None]
            if vals:
                lines.append(" | ".join(vals))
    wb.close()
    res.extracted_text = "\n".join(lines)
    return res


def _extract_plain_text(file_path: Path, max_bytes: int) -> ExtractionResult:
    res = ExtractionResult()
    with file_path.open("rb") as f:
        raw = f.read(max_bytes)
    # Detect binary files (e.g. MPEG-TS .ts video misnamed as code) by NUL byte in header
    if b"\x00" in raw[:4096]:
        res.metadata["binary_skipped"] = True
        return res
    text = raw.decode("utf-8", errors="replace").replace("\x00", "")
    res.metadata["char_count"] = len(text)
    res.extracted_text = text
    return res


def _extract_archive(file_path: Path) -> ExtractionResult:
    """Inspect archive manifest without extracting files to disk."""
    res = ExtractionResult()
    ext = file_path.suffix.lower()
    members: list[str] = []
    total_uncompressed = 0

    if ext == ".zip" and zipfile.is_zipfile(file_path):
        with zipfile.ZipFile(file_path, "r") as zf:
            infos = zf.infolist()
            res.metadata["member_count"] = len(infos)
            for info in infos[:200]:
                members.append(f"{info.filename} ({info.file_size} B)")
                total_uncompressed += info.file_size
    elif ext in (".tar", ".gz", ".tgz", ".bz2", ".xz"):
        with tarfile.open(file_path, "r:*") as tf:
            infos = tf.getmembers()
            res.metadata["member_count"] = len(infos)
            for info in infos[:200]:
                members.append(f"{info.name} ({info.size} B)")
                total_uncompressed += info.size

    res.metadata["uncompressed_bytes"] = total_uncompressed
    if members:
        res.extracted_text = "Archive contents:\n" + "\n".join(members)
    return res


def _extract_media_ffprobe(
    file_path: Path,
    file_id: int,
    category: str,
    thumbs_dir: Path,
    max_edge: int,
) -> ExtractionResult:
    res = ExtractionResult()
    ffprobe = shutil.which("ffprobe")
    if ffprobe:
        try:
            proc = subprocess.run(
                [
                    ffprobe,
                    "-v",
                    "quiet",
                    "-print_format",
                    "json",
                    "-show_format",
                    "-show_streams",
                    str(file_path),
                ],
                capture_output=True,
                text=True,
                timeout=15,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout:
                data = json.loads(proc.stdout)
                fmt = data.get("format", {})
                if "duration" in fmt:
                    res.metadata["duration_sec"] = round(float(fmt["duration"]), 2)
                if "bit_rate" in fmt:
                    res.metadata["bit_rate"] = int(fmt["bit_rate"])
                res.metadata["format_name"] = fmt.get("format_name")
                if "tags" in fmt:
                    res.metadata["tags"] = fmt["tags"]
                streams = data.get("streams", [])
                for st in streams:
                    if st.get("codec_type") == "video":
                        res.metadata["width"] = st.get("width")
                        res.metadata["height"] = st.get("height")
                        res.metadata["video_codec"] = st.get("codec_name")
                    elif st.get("codec_type") == "audio":
                        res.metadata["audio_codec"] = st.get("codec_name")
        except Exception:
            pass

    # Extract a bright, non-black representative keyframe for videos
    ffmpeg = shutil.which("ffmpeg")
    if category == "video" and ffmpeg:
        try:
            thumbs_dir.mkdir(parents=True, exist_ok=True)
            thumb_file = thumbs_dir / f"{file_id}.webp"
            dur = float(res.metadata.get("duration_sec") or 0)
            # Seek past typical black intro/fade-in (10% into video, capped at 30s)
            seek_sec = min(30.0, max(1.0, dur * 0.10)) if dur > 2.0 else 0.0
            subprocess.run(
                [
                    ffmpeg,
                    "-y",
                    "-ss",
                    f"{seek_sec:.2f}",
                    "-i",
                    str(file_path),
                    "-vf",
                    f"thumbnail=15,scale='min({max_edge},iw)':-2",
                    "-frames:v",
                    "1",
                    str(thumb_file),
                ],
                capture_output=True,
                timeout=25,
                check=False,
            )
            if thumb_file.is_file() and thumb_file.stat().st_size > 0:
                res.thumb_path = str(thumb_file)
                with Image.open(thumb_file) as img:
                    res.phash = compute_dhash(img)
        except Exception:
            pass

    return res


def chunk_text(text: str, chunk_size: int = 800, overlap: int = 120) -> list[str]:
    clean = text.strip()
    if not clean:
        return []
    if len(clean) <= chunk_size:
        return [clean]
    chunks: list[str] = []
    start = 0
    step = max(1, chunk_size - overlap)
    while start < len(clean):
        piece = clean[start : start + chunk_size].strip()
        if piece:
            chunks.append(piece)
        start += step
    return chunks


def _extract_sync(
    file_path: Path,
    file_id: int,
    category: str,
    thumbs_dir: Path,
    max_edge: int,
    max_text_bytes: int,
) -> ExtractionResult:
    ext = file_path.suffix.lower()
    if category == "image":
        try:
            return _extract_image(file_path, file_id, thumbs_dir, max_edge)
        except Exception:
            return ExtractionResult(metadata={"note": "image_decode_fallback"})
    if ext == ".pdf":
        return _extract_pdf(file_path, max_text_bytes)
    if ext == ".docx":
        return _extract_docx(file_path)
    if ext == ".xlsx":
        return _extract_xlsx(file_path)
    if category in ("document", "code") and ext in (
        ".txt", ".md", ".markdown", ".csv", ".tsv", ".py", ".js", ".ts", ".tsx",
        ".jsx", ".go", ".rs", ".java", ".c", ".cpp", ".h", ".json", ".yaml",
        ".yml", ".toml", ".ini", ".xml", ".html", ".css", ".sql", ".sh",
    ):
        return _extract_plain_text(file_path, max_text_bytes)
    if category == "archive":
        try:
            return _extract_archive(file_path)
        except Exception:
            return ExtractionResult()
    if category in ("video", "audio"):
        return _extract_media_ffprobe(file_path, file_id, category, thumbs_dir, max_edge)
    return ExtractionResult()


async def extract_file(
    file_path: Path,
    file_id: int,
    category: str,
    thumbs_dir: Path | None = None,
) -> ExtractionResult:
    return await asyncio.to_thread(
        _extract_sync,
        file_path,
        file_id,
        category,
        thumbs_dir or settings.resolved_thumbs_dir,
        settings.thumbnail_max_edge,
        settings.max_text_extract_bytes,
    )
