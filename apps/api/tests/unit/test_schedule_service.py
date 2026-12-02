from __future__ import annotations

from datetime import UTC, datetime

from app.modules.classes.client import ClassSearchUnavailable, SearchFilters
from app.modules.classes.schemas import ClassSearchResult, ClassSection
from app.modules.schedule.offerings import offering
from app.modules.schedule.schemas import PlannedCourse, ScheduleRequest, ScheduleRules
from app.modules.schedule.service import ScheduleService
from app.modules.schedule.week import week_stats
from tests.unit.schedule_sections import meeting, section

FETCHED_AT = datetime(2026, 11, 28, 12, tzinfo=UTC)


class FakeClassSearch:
    """Banner's search over a fixed term, `page_size` rows a page."""

    def __init__(self, *sections: ClassSection, page_size: int = 500, down=()):
        self.sections = sections
        self.page_size = page_size
        self.down = set(down)
        self.searches: list[SearchFilters] = []

    async def search(self, filters: SearchFilters) -> ClassSearchResult:
        self.searches.append(filters)
        if filters.subject + filters.course_number in self.down:
            raise ClassSearchUnavailable
        rows = [
            s
            for s in self.sections
            if s.subject == filters.subject
            and s.course_number.startswith(filters.course_number)
        ]
        page = rows[filters.offset : filters.offset + self.page_size]
        return ClassSearchResult(
            total_count=len(rows), sections=page, fetched_at=FETCHED_AT
        )


def request(*courses: str, **rules) -> ScheduleRequest:
    return ScheduleRequest(
        term="202703",
        courses=[
            PlannedCourse(subject=c.rstrip("0123456789"), course_number=c[-4:])
            for c in courses
        ],
        rules=ScheduleRules(**rules),
    )


async def build(classes: FakeClassSearch, req: ScheduleRequest):
    return await ScheduleService(classes).build(req)  # type: ignore[arg-type]


async def test_builds_weeks_with_the_sections_they_use():
    classes = FakeClassSearch(
        section("1", "CIS2168", meeting("TR", "0930", "1045")),
        section("2", "CIS2168", meeting("TR", "0930", "1045"), seats=2),
        section("3", "CIS2107", meeting("MW", "1000", "1050")),
    )
    result = await build(classes, request("CIS2168", "CIS2107"))
    assert (result.total, result.total_complete) == (1, True)
    [week] = result.schedules
    assert sorted(week.crns) == ["1", "3"]
    assert week.alternatives == {"1": ["2"]}
    assert {s.course_reference_number for s in result.sections} == {"1", "2", "3"}
    assert week.stats.days_on_campus == ["M", "T", "W", "R"]


async def test_loads_every_page_and_only_the_course_asked_for():
    """ENG 0802 had 107 sections in Spring 2027; a looser match found ENG 08021."""
    sections = [
        section(
            str(n),
            "ENG0802",
            meeting("MW", f"{8 + n % 10:02d}00", f"{8 + n % 10:02d}50"),
        )
        for n in range(107)
    ]
    other = section("999", "ENG08021", meeting("F", "0900", "0950"))
    classes = FakeClassSearch(*sections, other, page_size=50)
    result = await build(classes, request("ENG0802"))
    assert [f.offset for f in classes.searches] == [0, 50, 100]
    assert result.total == 10
    assert "999" not in {s.course_reference_number for s in result.sections}


async def test_leaves_out_a_course_banner_did_not_return():
    classes = FakeClassSearch(section("1", "CIS2168", meeting()), down={"CIS2107"})
    result = await build(classes, request("CIS2168", "CIS2107"))
    assert result.unavailable == ["CIS2107"]
    assert result.total == 1


async def test_suggests_the_day_that_gives_the_most_weeks():
    classes = FakeClassSearch(
        section("1", "CIS2168", meeting("TR", "0930", "1045")),
        section("2", "CIS2107", meeting("F", "1000", "1050")),
        section("3", "CIS2107", meeting("F", "1300", "1350")),
        section("4", "CIS2107", meeting("S", "1000", "1050")),
    )
    result = await build(
        classes, request("CIS2168", "CIS2107", days=["M", "T", "W", "R"])
    )
    assert result.schedules == []
    assert result.notes == {"CIS2107": "No section fits these days"}
    assert result.suggestion is not None
    assert (result.suggestion.day, result.suggestion.schedules) == ("F", 2)


async def test_says_when_nothing_fits_the_rules():
    classes = FakeClassSearch(section("1", "CIS2168", meeting("TR", "0930", "1045")))
    result = await build(classes, request("CIS2168", start_after=11 * 60))
    assert result.nothing_to_place
    assert result.suggestion is None
    assert result.notes == {"CIS2168": "No section fits your times"}


class TestWeekStats:
    def test_leaves_virtual_meetings_off_campus_and_one_offs_out_of_the_week(self):
        stats = week_stats(
            [
                offering(section("1", "A1000", meeting("MW", "1000", "1050"))),
                offering(
                    section(
                        "2",
                        "B1000",
                        meeting("F", "1200", "1250", kind="Virtual Meeting"),
                    )
                ),
                offering(
                    section(
                        "3",
                        "C1000",
                        meeting(
                            "T",
                            "1730",
                            "1900",
                            start_date="02/09/2027",
                            end_date="02/09/2027",
                        ),
                    )
                ),
            ]
        )
        assert stats.days_on_campus == ["M", "W"]
        assert stats.days_with_classes == ["M", "W", "F"]
        assert stats.latest_end == 12 * 60 + 50

    def test_sums_time_between_classes(self):
        stats = week_stats(
            [
                offering(section("1", "A1000", meeting("TR", "0930", "1050"))),
                offering(section("2", "B1000", meeting("MWF", "1000", "1050"))),
                offering(section("3", "C1000", meeting("TR", "1230", "1350"))),
                offering(section("4", "D1000", meeting("W", "1300", "1450"))),
            ]
        )
        assert (stats.earliest_start, stats.latest_end) == (570, 890)
        # T and R: 10:50→12:30 (100 each); W: 10:50→13:00 (130)
        assert (stats.minutes_between_classes, stats.longest_gap) == (330, 130)

    def test_flags_a_tight_campus_change(self):
        main = offering(section("1", "A1000", meeting("M", "0900", "0950")))
        hsc = offering(
            section(
                "2", "B1000", meeting("M", "1000", "1050", campus="Health Sciences")
            )
        )
        later = offering(
            section(
                "3", "C1000", meeting("M", "1300", "1350", campus="Health Sciences")
            )
        )
        assert week_stats([main, hsc]).tight_campus_change
        assert not week_stats([main, later]).tight_campus_change

    def test_flags_online_and_part_of_term_courses(self):
        online = offering(section("1", "A1000", meeting("", None, None)))
        half = offering(
            section(
                "2",
                "B1000",
                meeting(
                    "MW", "1000", "1115", start_date="03/02/2027", end_date="05/04/2027"
                ),
            )
        )
        stats = week_stats([online, half])
        assert stats.online and stats.part_of_term
