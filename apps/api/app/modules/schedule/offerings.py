"""Banner's sections as the schedule builder sees them.

A section becomes an `Offering`: its timed meetings as blocks in minutes,
the part of the course it is, and the seats any student can take.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date, datetime
from functools import cached_property

from app.modules.classes.schemas import ClassSection, MeetingTime
from app.modules.schedule.schemas import SeatRule

DAY_LETTERS = "MTWRFSU"
_DAY_FIELDS = (
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
    "sunday",
)
# Banner's meeting type for a meeting held online at a set time, which
# doesn't bring anyone to campus.
VIRTUAL_MEETING = "Virtual Meeting"
# A block shorter than this (a field trip, a one-evening seminar) isn't part
# of the weekly routine: it still clashes on its dates, but no rule or score
# looks at it.
WEEKLY_MIN_DAYS = 14
# A combined "Lecture and Lab" section is the main meeting, so only a type
# that starts with one of these is a separate part of the course.
_SUPPORT_TYPE = re.compile(r"^(lab|laboratory|recitation|discussion)\b", re.IGNORECASE)


def component(schedule_type: str) -> str:
    """The part of a course a section is, of which a schedule takes one each:
    "main" for every format of the main meeting (MATH 1041 has "Base Lecture"
    and "Lecture and Recitation" sections, either of which will do), or the
    support part a separate CRN covers ("lab", "recitation")."""
    match = _SUPPORT_TYPE.match(schedule_type)
    if not match:
        return "main"
    support = match.group(1).lower()
    return "lab" if support.startswith("lab") else support


@dataclass(frozen=True, slots=True)
class Block:
    """One timed meeting: days, minutes after midnight, and the dates it runs."""

    days: str
    start: int
    end: int
    start_date: date | None
    end_date: date | None
    meeting_type: str
    campus: str

    @property
    def weekly(self) -> bool:
        if not (self.start_date and self.end_date):
            return True
        return (self.end_date - self.start_date).days >= WEEKLY_MIN_DAYS

    @property
    def virtual(self) -> bool:
        return self.meeting_type == VIRTUAL_MEETING

    @property
    def key(self) -> tuple:
        """What makes two blocks the same meeting time."""
        return (
            self.days,
            self.start,
            self.end,
            self.start_date or date.min,
            self.end_date or date.min,
        )


@dataclass(frozen=True)
class Offering:
    section: ClassSection
    blocks: tuple[Block, ...]
    """Timed meetings only; none for an online or TBA section."""
    component: str

    @property
    def crn(self) -> str:
        return self.section.course_reference_number

    @property
    def course_id(self) -> str:
        return self.section.subject_course

    @property
    def untimed(self) -> bool:
        return not self.blocks

    @cached_property
    def weekly_blocks(self) -> tuple[Block, ...]:
        return tuple(b for b in self.blocks if b.weekly)

    @property
    def seats(self) -> int:
        """Seats any student can take: none in a section the department closed,
        and none of those held for certain students."""
        if not self.section.open_section:
            return 0
        return self.section.seats_available - self.section.reserved_seats_available

    @property
    def full(self) -> bool:
        return self.seats <= 0

    def has_room(self, rule: SeatRule) -> bool:
        """A seat now, or with the waitlist rule a spot on the waitlist."""
        if not self.section.open_section:
            return False
        return self.seats > 0 or (
            rule == "waitlist" and self.section.wait_available > 0
        )


def offering(section: ClassSection) -> Offering:
    return Offering(
        section=section,
        blocks=tuple(
            block
            for meeting in section.meetings_faculty
            if (block := _block(meeting.meeting_time, section.campus_description))
        ),
        component=component(section.schedule_type_description),
    )


def _block(time: MeetingTime, campus: str) -> Block | None:
    days = "".join(
        letter
        for letter, field in zip(DAY_LETTERS, _DAY_FIELDS, strict=True)
        if getattr(time, field)
    )
    if not (days and time.begin_time and time.end_time):
        return None
    start, end = _minutes(time.begin_time), _minutes(time.end_time)
    if end <= start:
        return None
    return Block(
        days=days,
        start=start,
        end=end,
        start_date=_banner_date(time.start_date),
        end_date=_banner_date(time.end_date),
        meeting_type=time.meeting_type_description or "",
        campus=time.campus_description or campus,
    )


def _minutes(banner_time: str) -> int:
    """Banner's "HHMM" as minutes after midnight."""
    return int(banner_time[:2]) * 60 + int(banner_time[2:])


def _banner_date(value: str | None) -> date | None:
    """Banner's "MM/DD/YYYY"."""
    try:
        return datetime.strptime(value, "%m/%d/%Y").date() if value else None
    except ValueError:
        return None
