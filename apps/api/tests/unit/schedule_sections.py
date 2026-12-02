"""Banner sections for the schedule builder's tests."""

from __future__ import annotations

from app.modules.classes.schemas import (
    ClassSection,
    MeetingFaculty,
    MeetingTime,
)

_DAY_FIELDS = {
    "M": "monday",
    "T": "tuesday",
    "W": "wednesday",
    "R": "thursday",
    "F": "friday",
    "S": "saturday",
    "U": "sunday",
}


def meeting(
    days: str = "TR",
    begin: str | None = "0930",
    end: str | None = "1045",
    *,
    start_date: str = "01/11/2027",
    end_date: str = "05/04/2027",
    kind: str = "Class",
    campus: str = "Main",
) -> MeetingTime:
    return MeetingTime(
        begin_time=begin,
        end_time=end,
        start_date=start_date,
        end_date=end_date,
        meeting_type_description=kind,
        campus_description=campus,
        **{field: letter in days for letter, field in _DAY_FIELDS.items()},
    )


def section(
    crn: str,
    course: str = "CIS2168",
    *meetings: MeetingTime,
    schedule_type: str = "Lecture",
    seats: int = 12,
    reserved: int = 0,
    wait: int = 10,
    open_section: bool = True,
    campus: str = "Main",
) -> ClassSection:
    subject = course.rstrip("0123456789")
    return ClassSection(
        id=int(crn) if crn.isdigit() else 0,
        term="202703",
        term_desc="2027 Spring",
        course_reference_number=crn,
        course_number=course[len(subject) :],
        subject=subject,
        sequence_number=crn[-3:],
        campus_description=campus,
        schedule_type_description=schedule_type,
        course_title=course,
        maximum_enrollment=30,
        seats_available=seats,
        reserved_seats_available=reserved,
        wait_capacity=10,
        wait_available=wait,
        open_section=open_section,
        subject_course=course,
        meetings_faculty=[
            MeetingFaculty(meeting_time=m) for m in meetings or [meeting()]
        ],
    )
