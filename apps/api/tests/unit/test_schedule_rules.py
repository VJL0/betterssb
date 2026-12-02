from __future__ import annotations

from app.modules.classes.schemas import ClassSection
from app.modules.schedule.offerings import offering
from app.modules.schedule.rules import Course, offered, place
from app.modules.schedule.schemas import PlannedCourse, ScheduleRules
from tests.unit.schedule_sections import meeting, section

DS001 = section("41207", "CIS2168", meeting("TR", "0930", "1045"))
DS002 = section("41208", "CIS2168", meeting("MWF", "1100", "1150"))
SYS001 = section("41311", "CIS2107", meeting("MW", "1000", "1050"), seats=3)
SYS_LAB = section(
    "41315", "CIS2107", meeting("F", "1300", "1450"), schedule_type="Laboratory"
)
ONLINE = section("52001", "MATH1041", meeting("", None, None))
PLANNED = {"CIS2168": ["41207"], "CIS2107": ["41311"], "MATH1041": ["52001"]}


def courses(*sections: ClassSection, only_planned: str = "") -> list[Course]:
    by_course: dict[str, list[ClassSection]] = {c: [] for c in PLANNED}
    for s in sections:
        by_course.setdefault(s.subject_course, []).append(s)
    return [
        Course(
            PlannedCourse(
                subject=course_id.rstrip("0123456789"),
                course_number=course_id[-4:],
                planned_crns=PLANNED.get(course_id, []),
                only_planned=course_id == only_planned,
            ),
            [offering(s) for s in found],
        )
        for course_id, found in by_course.items()
    ]


def crns(placement) -> set[str]:
    return {o.crn for o in placement.candidates}


EVERYTHING = (DS001, DS002, SYS001, SYS_LAB, ONLINE)


def test_takes_an_online_only_course_as_a_choice():
    placement = place(courses(*EVERYTHING), ScheduleRules())
    assert placement.notes == {}
    assert crns(placement) == {"41207", "41208", "41311", "41315", "52001"}


def test_tries_online_sections_of_a_course_with_timed_ones_only_when_asked():
    online_ds = section("41299", "CIS2168", meeting("", None, None))
    plan = courses(*EVERYTHING, online_ds)
    assert "41299" not in crns(place(plan, ScheduleRules()))
    assert "41299" in crns(place(plan, ScheduleRules(online=True)))


def test_notes_a_course_banner_has_no_section_of():
    placement = place(courses(DS001), ScheduleRules())
    assert placement.notes["CIS2107"] == "No sections this term"


def test_keeps_to_the_campus_unless_any_is_picked():
    japan = section("41280", "CIS2168", meeting("MWF", "1300", "1350"), campus="Japan")
    plan = courses(DS001, japan, SYS001, SYS_LAB, ONLINE)
    assert "41280" not in crns(place(plan, ScheduleRules()))
    assert "41280" in crns(place(plan, ScheduleRules(campus=None)))
    japan_only = place(plan, ScheduleRules(campus="Japan"))
    # The planned sections stay; CIS 2107's lab has no Japan section.
    assert japan_only.notes["CIS2107"] == "No section at Japan"


class TestSeats:
    FULL_WAITLIST = section("41208", "CIS2168", meeting("MWF", "1100", "1150"), seats=0)
    CLOSED = section(
        "41209", "CIS2168", meeting("MWF", "1300", "1350"), seats=0, wait=0
    )

    def test_takes_waitlisted_sections_but_never_closed_ones(self):
        found = crns(
            place(
                courses(
                    DS001, self.FULL_WAITLIST, self.CLOSED, SYS001, SYS_LAB, ONLINE
                ),
                ScheduleRules(),
            )
        )
        assert "41208" in found and "41209" not in found

    def test_takes_only_open_sections_with_the_open_rule(self):
        found = crns(
            place(
                courses(DS001, self.FULL_WAITLIST, SYS001, SYS_LAB, ONLINE),
                ScheduleRules(seats="open"),
            )
        )
        assert "41208" not in found

    def test_leaves_out_reserved_seats_and_a_closed_section(self):
        reserved = section(
            "41210",
            "CIS2168",
            meeting("MWF", "1400", "1450"),
            seats=6,
            reserved=6,
            wait=0,
        )
        dept_closed = section(
            "41211",
            "CIS2168",
            meeting("MWF", "1500", "1550"),
            seats=1,
            open_section=False,
        )
        found = crns(
            place(
                courses(DS001, reserved, dept_closed, SYS001, SYS_LAB, ONLINE),
                ScheduleRules(),
            )
        )
        assert not {"41210", "41211"} & found

    def test_keeps_a_planned_section_whatever_its_seats(self):
        planned_full = section("41207", "CIS2168", meeting(), seats=0, wait=0)
        found = crns(
            place(
                courses(planned_full, SYS001, SYS_LAB, ONLINE),
                ScheduleRules(seats="open"),
            )
        )
        assert "41207" in found

    def test_notes_a_course_left_without_room(self):
        placement = place(
            courses(self.FULL_WAITLIST, SYS001, SYS_LAB, ONLINE),
            ScheduleRules(seats="open"),
        )
        assert placement.notes["CIS2168"] == "No section has open seats"
        assert not any(o.course_id == "CIS2168" for o in placement.candidates)


def test_takes_either_format_of_the_main_meeting():
    recitation_format = section(
        "41290",
        "CIS2168",
        meeting("MWF", "1320", "1430"),
        schedule_type="Lecture and Recitation",
    )
    placement = place(
        courses(DS001, recitation_format, SYS001, SYS_LAB, ONLINE), ScheduleRules()
    )
    parts = {o.component for o in placement.candidates if o.course_id == "CIS2168"}
    assert parts == {"main"}


def test_holds_only_weekly_meetings_to_the_time_and_day_rules():
    with_trip = section(
        "41296",
        "CIS2168",
        meeting("TR", "0930", "1045"),
        meeting("S", "0800", "2000", start_date="03/13/2027", end_date="03/13/2027"),
    )
    rules = ScheduleRules(end_before=17 * 60, days=["M", "T", "W", "R", "F"])
    assert "41296" in crns(place(courses(with_trip, SYS001, SYS_LAB, ONLINE), rules))


def test_leaves_out_a_lecture_only_section_that_skips_the_lab():
    """BIOL 1112 in Spring 2027: 000 is only the TR lecture 001 and 002 share."""
    lecture = meeting("TR", "0800", "0920", kind="Lecture")
    shell = section("51183", "BIOL1112", lecture, schedule_type="Lecture and Lab")
    with_lab = section(
        "51184",
        "BIOL1112",
        lecture,
        meeting("M", "1730", "2020", kind="Laboratory"),
        schedule_type="Lecture and Lab",
    )
    biology = Course(
        PlannedCourse(subject="BIOL", course_number="1112"),
        [offering(shell), offering(with_lab)],
    )
    assert crns(place([biology], ScheduleRules())) == {"51184"}
    exempt = Course(
        PlannedCourse(subject="BIOL", course_number="1112", planned_crns=["51183"]),
        biology.offerings,
    )
    assert "51183" in crns(place([exempt], ScheduleRules()))


def test_leaves_out_a_course_whose_lab_no_longer_fits_the_times():
    placement = place(courses(*EVERYTHING), ScheduleRules(end_before=13 * 60))
    assert placement.notes["CIS2107"] == "No section fits your times"
    assert not any(o.course_id == "CIS2107" for o in placement.candidates)


def test_drops_sections_outside_the_time_rules():
    found = crns(place(courses(*EVERYTHING), ScheduleRules(start_after=10 * 60)))
    assert "41207" not in found and "41208" in found


def test_gives_the_search_nothing_when_the_day_rule_rules_out_a_whole_course():
    placement = place(courses(*EVERYTHING), ScheduleRules(days=["M", "T", "W", "R"]))
    assert placement.notes["CIS2107"] == "No section fits these days"
    assert placement.candidates == []
    assert placement.blocked_by_days and not placement.nothing_to_place


def test_keeps_a_course_to_its_planned_sections_when_asked():
    found = crns(place(courses(*EVERYTHING, only_planned="CIS2168"), ScheduleRules()))
    assert "41208" not in found


def test_offers_the_campuses_and_days_the_sections_have():
    saturday = section(
        "41297", "CIS2168", meeting("S", "0900", "1200"), campus="Ambler"
    )
    assert offered(courses(*EVERYTHING, saturday)).model_dump() == {
        "campuses": ["Ambler", "Main"],
        "days": ["M", "T", "W", "R", "F", "S"],
    }
