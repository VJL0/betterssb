from __future__ import annotations

from typing import Literal

from pydantic import Field

from app.modules.classes.schemas import ClassSection
from app.shared.schemas import BaseSchema

MAX_COURSES = 20
MAX_RESULTS_LIMIT = 50
MINUTES_PER_DAY = 24 * 60

DayLetter = Literal["M", "T", "W", "R", "F", "S", "U"]
ALL_DAYS: list[DayLetter] = ["M", "T", "W", "R", "F", "S", "U"]
SeatRule = Literal["waitlist", "open"]


class PlannedCourse(BaseSchema):
    subject: str = Field(pattern=r"^[A-Z]{2,4}$", examples=["CIS"])
    course_number: str = Field(pattern=r"^[0-9A-Z]{4}$", examples=["2168"])
    planned_crns: list[str] = Field(
        default_factory=list,
        description="Sections already in the plan. They stay in whatever their "
        "seats, campus or format, since the student may already hold them.",
    )
    only_planned: bool = Field(
        default=False, description="Keep the course to its planned sections."
    )


class ScheduleRules(BaseSchema):
    """Hard limits: a section outside them is never tried."""

    days: list[DayLetter] = Field(
        default_factory=lambda: list(ALL_DAYS),
        description="Days a weekly meeting may fall on.",
    )
    start_after: int | None = Field(
        default=None, ge=0, le=MINUTES_PER_DAY, description="Minutes after midnight."
    )
    end_before: int | None = Field(
        default=None, ge=0, le=MINUTES_PER_DAY, description="Minutes after midnight."
    )
    seats: SeatRule = Field(
        default="waitlist",
        description="`waitlist` also tries full sections with waitlist room.",
    )
    campus: str | None = Field(
        default="Main", description="Banner's campus name; none for any campus."
    )
    online: bool = Field(
        default=False,
        description="Also try sections with no set time when a course has others.",
    )


class ScheduleRequest(BaseSchema):
    term: str = Field(pattern=r"^\d{6}$", description="Banner term code")
    courses: list[PlannedCourse] = Field(max_length=MAX_COURSES)
    rules: ScheduleRules = Field(default_factory=ScheduleRules)
    max_results: int = Field(default=MAX_RESULTS_LIMIT, ge=1, le=MAX_RESULTS_LIMIT)


class WeekStats(BaseSchema):
    days_on_campus: list[DayLetter] = Field(
        description="Days with a class in person; a virtual meeting doesn't count."
    )
    days_with_classes: list[DayLetter]
    earliest_start: int | None = Field(description="Minutes after midnight.")
    latest_end: int | None
    minutes_between_classes: int
    longest_gap: int
    online: bool = Field(description="Takes a section with no set time.")
    part_of_term: bool = Field(description="Takes a course that runs part of the term.")
    tight_campus_change: bool = Field(
        description="Some day has back-to-back classes on two campuses less than "
        "an hour apart."
    )


class BuiltSchedule(BaseSchema):
    crns: list[str] = Field(
        description="One section per part of each course: of the sections meeting "
        "at those times, the one with the most open seats."
    )
    alternatives: dict[str, list[str]] = Field(
        description="Other sections meeting at the same times as a CRN in `crns`, "
        "most open seats first. Any of them makes the same week."
    )
    score: float = Field(description="0-100: early starts, late ends and gaps cost.")
    full_sections: int = Field(description="Sections without a seat anyone can take.")
    stats: WeekStats


class Offered(BaseSchema):
    """What the courses' sections offer, so the rules show only choices that matter."""

    campuses: list[str]
    days: list[DayLetter] = Field(description="Days some weekly meeting falls on.")


class DaySuggestion(BaseSchema):
    day: DayLetter
    schedules: int
    complete: bool = Field(description="False when `schedules` is a lower bound.")


class ScheduleBuild(BaseSchema):
    schedules: list[BuiltSchedule]
    total: int = Field(
        description="Conflict-free weeks, of which `schedules` are the best. "
        "Sections at the same times count once."
    )
    total_complete: bool = Field(
        description="False when counting stopped early, so `total` is a lower bound."
    )
    sections: list[ClassSection] = Field(
        description="Every section the schedules take or offer as alternatives."
    )
    notes: dict[str, str] = Field(
        description="Why a course is missing from the schedules, by Banner course id."
    )
    offered: Offered
    nothing_to_place: bool = Field(
        description="No course has a section within the campus, seat and time "
        "rules, even with every day allowed."
    )
    suggestion: DaySuggestion | None = Field(
        description="With no schedule, the one day that, allowed, gives the most."
    )
    unavailable: list[str] = Field(
        description="Courses whose sections Banner didn't return; left out."
    )
