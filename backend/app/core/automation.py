from __future__ import annotations

from datetime import datetime
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.db.models import SystemSetting

AUTOMATION_KEY = "automation_policy"


class AutomationPolicy(BaseModel):
    quiet_hours_enabled: bool = False
    quiet_start_hour: int = Field(default=1, ge=0, le=23)
    quiet_end_hour: int = Field(default=7, ge=0, le=23)
    worker_concurrency: int = Field(default=2, ge=1, le=8)
    reuse_duplicate_ai: bool = True
    rule_classify_binaries: bool = True


def is_within_run_window(policy: AutomationPolicy, now: datetime | None = None) -> bool:
    """Return True if the worker is allowed to run AI jobs at the given local time."""
    if not policy.quiet_hours_enabled:
        return True
    hour = (now or datetime.now()).hour
    start = policy.quiet_start_hour
    end = policy.quiet_end_hour
    if start == end:
        return True
    if start < end:
        return start <= hour < end
    # Wraps past midnight (e.g. 23:00 -> 07:00)
    return hour >= start or hour < end


async def get_automation_policy(session: AsyncSession) -> AutomationPolicy:
    row = await session.get(SystemSetting, AUTOMATION_KEY)
    if row and isinstance(row.value_json, dict):
        try:
            return AutomationPolicy(**row.value_json)
        except Exception:
            pass
    return AutomationPolicy()


async def save_automation_policy(
    session: AsyncSession, policy: AutomationPolicy
) -> AutomationPolicy:
    data: dict[str, Any] = policy.model_dump()
    row = await session.get(SystemSetting, AUTOMATION_KEY)
    if row is None:
        row = SystemSetting(key=AUTOMATION_KEY, value_json=data)
        session.add(row)
    else:
        row.value_json = data
    await session.commit()
    return policy
