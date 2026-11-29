from __future__ import annotations

from datetime import date

from pydantic import Field

from app.shared.schemas import BaseSchema


class Course(BaseSchema):
    id: str
    subject: str
    course_number: str
    title: str
    credits: float
    description: str = ""


class Section(BaseSchema):
    """One meeting block of a section. A CRN with several blocks sends one entry per block.

    A section with no set time (online, TBA) sends one block with no days or
    times: it's still a choice, one that never conflicts. Blocks clash only
    when their days, times and dates all overlap, so a course in the first
    half of the term never clashes with one in the second.
    """

    crn: str
    course_id: str
    instructor: str
    days: str = ""
    start_time: str | None = Field(
        default=None, description='"HH:MM", or none with no set time.'
    )
    end_time: str | None = Field(
        default=None, description='"HH:MM", or none with no set time.'
    )
    location: str = ""
    seats_available: int | None = Field(
        default=None,
        description="Open seats, if known. Zero or fewer leaves only the waitlist.",
    )
    max_seats: int = 0
    term: str = ""
    schedule_type: str = Field(
        default="", description="Banner schedule type (Lecture, Laboratory…)."
    )
    component: str = Field(
        default="",
        description="The part of the course the section is: a schedule takes one "
        "section of each component of each course, such as a lecture and a lab.",
    )
    meeting_type: str = Field(
        default="",
        description="Banner's meeting type, such as Class or Virtual Meeting.",
    )
    start_date: date | None = Field(
        default=None, description="First day of the block; none for the whole term."
    )
    end_date: date | None = Field(
        default=None, description="Last day of the block; none for the whole term."
    )


class Professor(BaseSchema):
    name: str
    department: str = ""
    rmp_id: str | None = None


class SchedulePreferences(BaseSchema):
    preferred_days: list[str] | None = None
    earliest_time: str | None = "08:00"
    latest_time: str | None = "22:00"
    max_gap_minutes: int | None = 120
    min_gap_minutes: int | None = 10


class GeneratedSchedule(BaseSchema):
    sections: list[Section]
    score: float
    warnings: list[str] = Field(default_factory=list)
    alternatives: dict[str, list[str]] = Field(
        default_factory=dict,
        description="Other sections meeting at the same times as a chosen CRN, "
        "most open seats first. Any of them makes the same week.",
    )


MAX_RESULTS_LIMIT = 50
# Every Main-campus section of a big course plan is a few hundred blocks.
MAX_BLOCKS = 5000


class GenerateRequest(BaseSchema):
    sections: list[Section] = Field(max_length=MAX_BLOCKS)
    preferences: SchedulePreferences = SchedulePreferences()
    max_results: int = Field(default=5, ge=1, le=MAX_RESULTS_LIMIT)


class GeneratedScheduleList(BaseSchema):
    schedules: list[GeneratedSchedule]
    total: int = Field(
        default=0,
        description="Conflict-free weeks found, of which `schedules` are the best. "
        "Sections at the same times count once.",
    )
    total_complete: bool = Field(
        default=True,
        description="False when counting stopped early, so `total` is a lower bound.",
    )
