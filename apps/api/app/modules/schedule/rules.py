"""Which sections the search may take, and why a course has none.

The rules are hard limits, so a section outside them is left out up front
rather than ranked low. They're applied in stages, each stricter than the
last, and the first stage that leaves a course without one of its parts
names the course's note.
"""

from __future__ import annotations

from dataclasses import dataclass, replace

from app.modules.schedule.offerings import DAY_LETTERS, Offering
from app.modules.schedule.schemas import (
    DayLetter,
    Offered,
    PlannedCourse,
    ScheduleRules,
    SeatRule,
)

# Banner's meeting types for the parts a combined section adds to its lecture.
_SUPPORT_MEETING_TYPES = frozenset({"Laboratory", "Recitation"})


@dataclass(frozen=True)
class Course:
    request: PlannedCourse
    offerings: list[Offering]

    @property
    def id(self) -> str:
        return f"{self.request.subject}{self.request.course_number}"


@dataclass(frozen=True)
class _Checks:
    campus: bool = False
    seats: bool = False
    times: bool = False
    days: bool = False


_OFFERED = _Checks()
_AT_CAMPUS = replace(_OFFERED, campus=True)
_WITH_ROOM = replace(_AT_CAMPUS, seats=True)
_WITHIN_TIMES = replace(_WITH_ROOM, times=True)
_WITHIN_RULES = replace(_WITHIN_TIMES, days=True)

_NO_ROOM_NOTE: dict[SeatRule, str] = {
    "open": "No section has open seats",
    "waitlist": "Every section and waitlist is full",
}


@dataclass(frozen=True)
class Placement:
    candidates: list[Offering]
    """What the search gets. Empty when the day rule rules out a whole course."""
    blocked_by_days: bool
    notes: dict[str, str]
    nothing_to_place: bool


def place(courses: list[Course], rules: ScheduleRules) -> Placement:
    """Applies the rules to each course's sections. A course with no section
    this term, none at the campus, none with room or none within the times
    is left out of the schedules with a note. One the day rule rules out
    entirely leaves no schedule at all, so the builder can suggest a day."""

    def stage(checks: _Checks) -> list[Offering]:
        return [o for c in courses for o in _candidates(c, rules, checks)]

    offered = stage(_OFFERED)
    within_times = stage(_WITHIN_TIMES)
    within_rules = stage(_WITHIN_RULES)
    missing = {
        "No sections this term": _incomplete(courses, offered, offered),
        f"No section at {rules.campus}": _incomplete(
            courses, offered, stage(_AT_CAMPUS)
        ),
        _NO_ROOM_NOTE[rules.seats]: _incomplete(courses, offered, stage(_WITH_ROOM)),
        "No section fits your times": _incomplete(courses, offered, within_times),
        "No section fits these days": _incomplete(courses, offered, within_rules),
    }
    notes: dict[str, str] = {}
    for note, course_ids in missing.items():
        for course_id in course_ids:
            notes.setdefault(course_id, note)

    left_out = missing["No section fits your times"]
    blocked_by_days = bool(missing["No section fits these days"] - left_out)
    placeable = [o for o in within_times if o.course_id not in left_out]
    return Placement(
        candidates=[]
        if blocked_by_days
        else [o for o in within_rules if o.course_id not in left_out],
        blocked_by_days=blocked_by_days,
        notes=notes,
        nothing_to_place=not placeable,
    )


def offered(courses: list[Course]) -> Offered:
    offerings = [o for c in courses for o in c.offerings]
    days = {d for o in offerings for b in o.weekly_blocks for d in b.days}
    return Offered(
        campuses=sorted({o.section.campus_description for o in offerings}),
        days=[d for d in DAY_LETTERS if d in days],  # type: ignore[misc]
    )


def with_day(rules: ScheduleRules, day: DayLetter) -> ScheduleRules:
    return rules.model_copy(update={"days": [*rules.days, day]})


def _candidates(
    course: Course, rules: ScheduleRules, checks: _Checks
) -> list[Offering]:
    """A course's sections within `checks`. Planned sections skip the online,
    campus and seat rules, since the student may already hold them; only
    weekly meetings answer to the times and days."""
    request = course.request
    planned = set(request.planned_crns)
    keep_planned = request.only_planned and bool(planned)
    # Online sections are tried for a course with nothing else, or when asked.
    online_only = all(o.untimed for o in course.offerings)
    lecture_only = _lecture_only(course.offerings)

    def takeable(o: Offering) -> bool:
        if o.crn in planned:
            return True
        if o.untimed and not (rules.online or online_only):
            return False
        if o.crn in lecture_only:
            return False
        elsewhere = rules.campus not in (None, o.section.campus_description)
        if checks.campus and elsewhere:
            return False
        return not checks.seats or o.has_room(rules.seats)

    def fits(o: Offering) -> bool:
        return all(
            (not checks.times or _within_times(b.start, b.end, rules))
            and (not checks.days or all(d in rules.days for d in b.days))
            for b in o.weekly_blocks
        )

    return [
        o
        for o in course.offerings
        if (not keep_planned or o.crn in planned) and takeable(o) and fits(o)
    ]


def _within_times(start: int, end: int, rules: ScheduleRules) -> bool:
    return (rules.start_after is None or start >= rules.start_after) and (
        rules.end_before is None or end <= rules.end_before
    )


def _lecture_only(offerings: list[Offering]) -> set[str]:
    """Sections holding only the lecture other sections share, without the
    lab or recitation those add. BIOL 1112 000 in Spring 2027 was the Tuesday
    and Thursday lecture of 001–008, each of which adds a lab; taking it
    alone skips the lab the course requires."""
    keyed = [(o, {b.key for b in o.blocks}) for o in offerings if o.blocks]
    lecture_only = set()
    for own, own_keys in keyed:
        for other, other_keys in keyed:
            if own_keys < other_keys and any(
                b.meeting_type in _SUPPORT_MEETING_TYPES and b.key not in own_keys
                for b in other.blocks
            ):
                lecture_only.add(own.crn)
                break
    return lecture_only


def _incomplete(
    courses: list[Course], available: list[Offering], kept: list[Offering]
) -> set[str]:
    """Courses missing a part in `kept` that `available` has: no sections
    left at all, or a lecture left without its lab. A schedule can't take
    half a course."""
    kept_parts = {(o.course_id, o.component) for o in kept}
    missing = {
        o.course_id for o in available if (o.course_id, o.component) not in kept_parts
    }
    placed = {o.course_id for o in kept}
    return {c.id for c in courses if c.id in missing or c.id not in placed}
