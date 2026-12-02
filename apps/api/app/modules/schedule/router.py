from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends

from app.modules.classes.router import get_class_search_service
from app.modules.classes.service import ClassSearchService
from app.modules.schedule.schemas import ScheduleBuild, ScheduleRequest
from app.modules.schedule.service import ScheduleService

router = APIRouter(prefix="/schedules", tags=["schedules"])


def get_schedule_service(
    classes: Annotated[ClassSearchService, Depends(get_class_search_service)],
) -> ScheduleService:
    return ScheduleService(classes)


# A custom method (AIP-136): a pure computation, so nothing is created.
@router.post(":generate", response_model=ScheduleBuild)
async def generate_schedules(
    body: ScheduleRequest,
    service: Annotated[ScheduleService, Depends(get_schedule_service)],
) -> ScheduleBuild:
    """Every conflict-free week the plan's courses allow under the rules, the
    best first, with why any course is left out. Sections come from Banner's
    class search, live seats included."""
    return await service.build(body)
