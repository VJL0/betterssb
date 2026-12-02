from __future__ import annotations

from datetime import date

import pytest

from app.modules.schedule.offerings import component, offering
from tests.unit.schedule_sections import meeting, section


@pytest.mark.parametrize(
    ("schedule_type", "part"),
    [
        ("Base Lecture", "main"),
        ("Lecture and Recitation", "main"),
        ("Lecture and Lab", "main"),
        ("Lab", "lab"),
        ("Laboratory", "lab"),
        ("Recitation", "recitation"),
        ("Discussion", "discussion"),
    ],
)
def test_every_format_of_the_main_meeting_is_one_part(schedule_type, part):
    assert component(schedule_type) == part


def test_reads_timed_meetings_as_minutes_and_dates():
    o = offering(
        section(
            "1",
            "CIS2168",
            meeting("MW", "1000", "1050", kind="Virtual Meeting"),
            meeting("", None, None),
        )
    )
    [block] = o.blocks
    assert (block.days, block.start, block.end) == ("MW", 600, 650)
    assert (block.start_date, block.end_date) == (date(2027, 1, 11), date(2027, 5, 4))
    assert block.virtual and block.weekly
    assert not o.untimed


def test_a_section_with_no_set_time_has_no_blocks():
    assert offering(section("1", "CIS2168", meeting("", None, None))).untimed


def test_a_meeting_of_a_few_days_is_not_weekly():
    trip = meeting("FS", "0800", "2000", start_date="03/12/2027", end_date="03/13/2027")
    o = offering(section("1", "CIS2168", meeting(), trip))
    assert len(o.blocks) == 2
    assert len(o.weekly_blocks) == 1


def test_counts_only_seats_anyone_can_take():
    """ACCT 3512 in Spring 2027: 17 open, 6 held for certain students."""
    assert offering(section("1", seats=17, reserved=6)).seats == 11
    held = offering(section("2", seats=4, reserved=4, wait=0))
    assert held.full and not held.has_room("waitlist")
    closed = offering(section("3", seats=1, open_section=False))
    assert closed.seats == 0 and not closed.has_room("waitlist")
    waitlist = offering(section("4", seats=0, wait=3))
    assert waitlist.has_room("waitlist") and not waitlist.has_room("open")
