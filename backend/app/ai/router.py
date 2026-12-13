from __future__ import annotations

import base64
import json
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.models import AIProvider


class PrivacyPolicyViolationError(RuntimeError):
    """Raised when a local_only file has no enabled local AI provider available."""


@dataclass
class AnalysisOutput:
    summary: str = ""
    ocr_text: str = ""
    tags: list[str] = field(default_factory=list)
    ai_category: str = ""
    suggested_name: str = ""
    model_used: str = ""


def _has_capability(provider: AIProvider, capability: str) -> bool:
    if capability == "vlm":
        return bool(provider.vlm_model)
    if capability == "llm":
        return bool(provider.llm_model or provider.vlm_model)
    if capability == "embedding":
        return bool(provider.embedding_model)
    if capability == "asr":
        return bool(provider.asr_model)
    return False


async def select_provider(
    session: AsyncSession,
    capability: str,
    privacy_policy: str = "local_only",
) -> AIProvider | None:
    """Select an AI provider respecting directory-level privacy_policy."""
    providers = (
        await session.execute(select(AIProvider).where(AIProvider.enabled.is_(True)))
    ).scalars().all()
    eligible = [p for p in providers if _has_capability(p, capability)]

    local_providers = [p for p in eligible if p.is_local]
    cloud_providers = [p for p in eligible if not p.is_local]

    if privacy_policy == "local_only":
        if local_providers:
            return local_providers[0]
        if cloud_providers:
            raise PrivacyPolicyViolationError(
                f"Privacy policy 'local_only' blocks routing capability '{capability}' to cloud providers."
            )
        return None

    if privacy_policy == "local_preferred":
        return local_providers[0] if local_providers else (cloud_providers[0] if cloud_providers else None)

    if privacy_policy == "cloud_preferred":
        return cloud_providers[0] if cloud_providers else (local_providers[0] if local_providers else None)

    return local_providers[0] if local_providers else (cloud_providers[0] if cloud_providers else None)


def _headers(provider: AIProvider) -> dict[str, str]:
    headers = {"Content-Type": "application/json"}
    if provider.api_key:
        headers["Authorization"] = f"Bearer {provider.api_key}"
    return headers


def _parse_json_response(raw_text: str) -> dict[str, Any]:
    text = raw_text.strip()
    # Strip markdown code fences if present
    fenced = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1)
    try:
        data = json.loads(text)
        if isinstance(data, dict):
            return data
    except json.JSONDecodeError:
        pass
    return {"summary": text[:500], "tags": []}


def _build_vlm_prompt(
    filename: str,
    category: str = "image",
    rel_path: str | None = None,
    metadata: dict[str, Any] | None = None,
) -> str:
    path_line = f"相对路径: {rel_path}\n" if rel_path else ""
    meta_str = json.dumps(metadata or {}, ensure_ascii=False)

    if category == "video":
        return (
            "你是 NAS 文件智能整理助手。注意：这张图片是从【视频文件】中抽取的代表性关键帧，原文件是视频而非静态图片或截图。\n"
            "请结合关键帧画面、原文件名、目录路径和视频元数据，判断该视频的真实内容与归档分类，并严格返回 JSON（不要输出多余解释）：\n"
            '{"summary": "中文简明描述视频内容(1-2句，不要写成截图)", '
            '"ocr_text": "画面中可见字幕或文字(无则空字符串)", '
            '"tags": ["3到8个简短中文或英文标签，勿加截图标签"], '
            '"ai_category": "视频归档大类(如 动漫番剧/电影/电视剧/纪录片/实拍视频/家庭录像/录屏教程/短视频/MV演唱会)", '
            '"suggested_name": "不含扩展名的简洁建议文件名"}\n'
            f"文件类型: 视频\n原文件名: {filename}\n{path_line}元数据: {meta_str}"
        )

    return (
        "你是 NAS 文件智能整理助手。请结合图片画面、原文件名、目录路径和元数据，分析这张图片并严格返回 JSON（不要输出多余解释）：\n"
        '{"summary": "中文简明描述(1-2句)", "ocr_text": "图中可见文字(无则空字符串)", '
        '"tags": ["3到8个简短中文或英文标签"], '
        '"ai_category": "场景大类(如 家庭照片/旅行风景/截图/证件/票据/设计素材/表情包/动漫壁纸)", '
        '"suggested_name": "不含扩展名的简洁建议文件名"}\n'
        f"文件类型: 图片\n原文件名: {filename}\n{path_line}元数据: {meta_str}"
    )


async def analyze_image_vlm(
    provider: AIProvider,
    thumb_path: Path,
    filename: str,
    metadata: dict[str, Any] | None = None,
    category: str = "image",
    rel_path: str | None = None,
) -> AnalysisOutput:
    model = provider.vlm_model or provider.llm_model
    assert model is not None
    b64 = base64.b64encode(thumb_path.read_bytes()).decode("ascii")
    mime = "image/webp" if thumb_path.suffix.lower() == ".webp" else "image/jpeg"

    prompt = _build_vlm_prompt(
        filename=filename,
        category=category,
        rel_path=rel_path,
        metadata=metadata,
    )

    payload = {
        "model": model,
        "temperature": 0.1,
        "max_tokens": 240,
        "chat_template_kwargs": {"enable_thinking": False},
        "messages": [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": prompt},
                    {"type": "image_url", "image_url": {"url": f"data:{mime};base64,{b64}"}},
                ],
            }
        ],
    }

    url = f"{provider.base_url.rstrip('/')}/chat/completions"
    async with httpx.AsyncClient(timeout=settings.ai_timeout_seconds) as client:
        resp = await client.post(url, headers=_headers(provider), json=payload)
        resp.raise_for_status()
        msg = resp.json()["choices"][0]["message"]
        content = msg.get("content") or msg.get("reasoning_content") or ""

    parsed = _parse_json_response(content)
    return AnalysisOutput(
        summary=str(parsed.get("summary") or ""),
        ocr_text=str(parsed.get("ocr_text") or ""),
        tags=[str(t).strip() for t in (parsed.get("tags") or []) if str(t).strip()][:12],
        ai_category=str(parsed.get("ai_category") or ""),
        suggested_name=str(parsed.get("suggested_name") or ""),
        model_used=model,
    )


async def analyze_text_llm(
    provider: AIProvider,
    text: str,
    filename: str,
    category: str,
    metadata: dict[str, Any] | None = None,
    rel_path: str | None = None,
) -> AnalysisOutput:
    model = provider.llm_model or provider.vlm_model
    assert model is not None
    snippet = text[:6000]
    path_line = f"相对路径: {rel_path}\n" if rel_path else ""
    prompt = (
        "你是 NAS 文件智能整理助手。请根据以下文件内容摘要并严格返回 JSON（不要输出多余解释）：\n"
        '{"summary": "中文内容摘要(1-3句)", "tags": ["3到8个关键词标签"], '
        '"ai_category": "归档大类(如 合同财务/技术文档/电子书/代码项目/备份压缩包)", '
        '"suggested_name": "不含扩展名的简洁建议文件名"}\n'
        f"文件名: {filename}\n文件类型: {category}\n{path_line}"
        f"元数据: {json.dumps(metadata or {}, ensure_ascii=False)}\n"
        f"内容片段:\n{snippet}"
    )

    payload = {
        "model": model,
        "temperature": 0.1,
        "max_tokens": 240,
        "chat_template_kwargs": {"enable_thinking": False},
        "messages": [{"role": "user", "content": prompt}],
    }
    url = f"{provider.base_url.rstrip('/')}/chat/completions"
    async with httpx.AsyncClient(timeout=settings.ai_timeout_seconds) as client:
        resp = await client.post(url, headers=_headers(provider), json=payload)
        resp.raise_for_status()
        msg = resp.json()["choices"][0]["message"]
        content = msg.get("content") or msg.get("reasoning_content") or ""

    parsed = _parse_json_response(content)
    return AnalysisOutput(
        summary=str(parsed.get("summary") or ""),
        tags=[str(t).strip() for t in (parsed.get("tags") or []) if str(t).strip()][:12],
        ai_category=str(parsed.get("ai_category") or ""),
        suggested_name=str(parsed.get("suggested_name") or ""),
        model_used=model,
    )


async def embed_texts(provider: AIProvider, texts: list[str]) -> list[list[float]]:
    if not texts or not provider.embedding_model:
        return []
    url = f"{provider.base_url.rstrip('/')}/embeddings"
    payload = {"model": provider.embedding_model, "input": texts}
    async with httpx.AsyncClient(timeout=settings.ai_timeout_seconds) as client:
        resp = await client.post(url, headers=_headers(provider), json=payload)
        resp.raise_for_status()
        data = resp.json().get("data", [])
    data.sort(key=lambda item: item.get("index", 0))
    return [item["embedding"] for item in data]


async def test_provider_connection(provider: AIProvider) -> dict[str, Any]:
    url = f"{provider.base_url.rstrip('/')}/models"
    t0 = time.perf_counter()
    try:
        async with httpx.AsyncClient(timeout=15.0) as client:
            resp = await client.get(url, headers=_headers(provider))
            latency_ms = round((time.perf_counter() - t0) * 1000, 1)
            resp.raise_for_status()
            body = resp.json()
            models = [m.get("id") for m in body.get("data", []) if isinstance(m, dict)]
            return {"ok": True, "latency_ms": latency_ms, "models": models}
    except Exception as exc:
        latency_ms = round((time.perf_counter() - t0) * 1000, 1)
        return {"ok": False, "latency_ms": latency_ms, "error": str(exc)}
