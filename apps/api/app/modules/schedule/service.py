"""The schedule builder, start to finish.

Given a term, the courses of a plan and the student's rules, it answers with
every conflict-free week, the best first:

1. Load every section of each course from the class search, which keeps
   Banner's answers in Redis (`app.modules.classes`).
2. Read each section as an offering: timed blocks in minutes, the part of
   the course it is, the seats anyone can take (`offerings.py`).
3. Apply the rules, noting why a course is left out (`rules.py`).
4. Rank the best weeks and count them all (`search.py`).
5. Describe each week: days, hours, gaps, warnings (`week.py`).
6. With no week while some day is off, find the day that, allowed, gives
   the most.
"""

from __future__ import annotations

import asyncio
import time
from dataclasses import dataclass

from app.modules.classes.client import ClassSearchUnavailable, SearchFilters
from app.modules.classes.schemas import ClassSection
from app.modules.classes.service import ClassSearchService
from app.modules.schedule.offerings import offering
from app.modules.schedule.rules import Course, offered, place, with_day
from app.modules.schedule.schemas import (
    ALL_DAYS,
    BuiltSchedule,
    DaySuggestion,
    PlannedCourse,
    ScheduleBuild,
    ScheduleRequest,
    ScheduleRules,
)
from app.modules.schedule.search import (
    COUNT_SECONDS,
    SEARCH_SECONDS,
    Clock,
    Deadline,
    Week,
    best,
    count,
    prepare,
)
from app.modules.schedule.week import week_stats

# Banner's most rows per page; one page holds any course at Temple.
BANNER_PAGE_SIZE = 500


@dataclass(frozen=True)
class _Loaded:
    request: PlannedCourse
    sections: list[ClassSection] | None
    """None when Banner didn't answer."""


class ScheduleService:
    def __init__(self, classes: ClassSearchService, clock: Clock = time.monotonic):
        self._classes = classes
        self._clock = clock

    async def build(self, request: ScheduleRequest) -> ScheduleBuild:
        loaded = await asyncio.gather(
            *(self._load(request.term, course) for course in request.courses)
        )
        # The search is CPU-bound; it runs off the event loop.
        return await asyncio.to_thread(self._build, request, loaded)

    async def _sections(
        self, term: str, subject: str, course_number: str
    ) -> list[ClassSection] | None:
        """Every row of a search, or None when Banner didn't answer."""
        rows: list[ClassSection] = []
        try:
            while True:
                page = await self._classes.search(
                    SearchFilters(
                        term=term,
                        subject=subject,
                        course_number=course_number,
                        offset=len(rows),
                        limit=BANNER_PAGE_SIZE,
                    )
                )
                rows += page.sections
                if not page.sections or len(rows) >= page.total_count:
                    return rows
        except ClassSearchUnavailable:
            return None

    async def _load(self, term: str, request: PlannedCourse) -> _Loaded:
        rows = await self._sections(term, request.subject, request.course_number)
        if rows is None:
            return _Loaded(request, None)
        # The search matches course numbers loosely; keep this course only.
        course_id = f"{request.subject}{request.course_number}"
        return _Loaded(request, [s for s in rows if s.subject_course == course_id])

    def _build(self, request: ScheduleRequest, loaded: list[_Loaded]) -> ScheduleBuild:
        courses = [
            Course(item.request, [offering(s) for s in item.sections])
            for item in loaded
            if item.sections is not None
        ]
        rules = request.rules
        placement = place(courses, rules)
        search = prepare(placement.candidates)
        weeks = best(search, request.max_results, Deadline(SEARCH_SECONDS, self._clock))
        total, complete = count(search, Deadline(COUNT_SECONDS, self._clock))
        return ScheduleBuild(
            schedules=[_built(week) for week in weeks],
            # Ranking can run out of time on a week counting then misses.
            total=max(total, len(weeks)),
            total_complete=complete,
            sections=_sections(weeks),
            notes=placement.notes,
            offered=offered(courses),
            nothing_to_place=placement.nothing_to_place,
            suggestion=None
            if weeks or placement.nothing_to_place
            else self._day_to_allow(courses, rules),
            unavailable=[
                f"{item.request.subject}{item.request.course_number}"
                for item in loaded
                if item.sections is None
            ],
        )

    def _day_to_allow(
        self, courses: list[Course], rules: ScheduleRules
    ) -> DaySuggestion | None:
        """The day off that, allowed, gives the most weeks."""
        days_off = [d for d in ALL_DAYS if d not in rules.days]
        suggestion: DaySuggestion | None = None
        for day in days_off:
            placement = place(courses, with_day(rules, day))
            weeks, complete = count(
                prepare(placement.candidates),
                Deadline(COUNT_SECONDS / len(days_off), self._clock),
            )
            if weeks and (not suggestion or weeks > suggestion.schedules):
                suggestion = DaySuggestion(day=day, schedules=weeks, complete=complete)
        return suggestion


def _built(week: Week) -> BuiltSchedule:
    return BuiltSchedule(
        crns=[c.first.crn for c in week.choices],
        alternatives={
            c.first.crn: [o.crn for o in c.sections[1:]]
            for c in week.choices
            if len(c.sections) > 1
        },
        score=week.score,
        full_sections=week.full,
        stats=week_stats([c.first for c in week.choices]),
    )


def _sections(weeks: list[Week]) -> list[ClassSection]:
    """Every section the weeks take or offer at the same times, once."""
    by_crn = {
        o.crn: o.section for week in weeks for c in week.choices for o in c.sections
    }
    return list(by_crn.values())
