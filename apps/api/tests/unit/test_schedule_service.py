from __future__ import annotations

import itertools
import random
from datetime import date

import pytest

from app.modules.schedule.schemas import SchedulePreferences, Section
from app.modules.schedule.service import (
    COUNT_SECONDS,
    ScheduleService,
    _parse_time,
    _score_schedule,
)


def _meeting(
    crn: str,
    course_id: str,
    days: str,
    start: str | None,
    end: str | None,
    component: str = "",
    seats_available: int | None = None,
) -> Section:
    return Section(
        crn=crn,
        course_id=course_id,
        instructor="X",
        days=days,
        start_time=start,
        end_time=end,
        schedule_type=component,
        component=component,
        seats_available=seats_available,
    )


class TestParseTime:
    def test_valid_time(self):
        t = _parse_time("09:30")
        assert t.hour == 9
        assert t.minute == 30

    def test_midnight(self):
        t = _parse_time("00:00")
        assert t.hour == 0

    def test_invalid_format(self):
        with pytest.raises(ValueError):
            _parse_time("9am")


def _clashes(a: Section, b: Section) -> bool:
    """Whether two blocks are ever in the same room at once: tests the
    generator through what it leaves out."""
    a = a.model_copy(update={"crn": "A", "course_id": "A"})
    b = b.model_copy(update={"crn": "B", "course_id": "B"})
    return (
        ScheduleService().generate_schedules([a, b], SchedulePreferences()).total == 0
    )


def _sec(days: str, start: str, end: str, **dates: date) -> Section:
    return Section(
        crn="X",
        course_id="X",
        instructor="X",
        days=days,
        start_time=start,
        end_time=end,
        **dates,
    )


class TestClashes:
    def test_no_overlap_different_days(self):
        assert not _clashes(_sec("MWF", "09:00", "09:50"), _sec("TR", "09:00", "09:50"))

    def test_overlap_same_day(self):
        assert _clashes(_sec("MWF", "09:00", "09:50"), _sec("MWF", "09:30", "10:20"))

    def test_adjacent_no_overlap(self):
        assert not _clashes(
            _sec("MWF", "09:00", "09:50"), _sec("MWF", "09:50", "10:40")
        )

    def test_contained(self):
        assert _clashes(_sec("T", "08:00", "11:00"), _sec("T", "09:00", "10:00"))

    def test_odd_minutes(self):
        assert not _clashes(_sec("M", "09:00", "10:52"), _sec("M", "10:53", "11:40"))
        assert _clashes(_sec("M", "09:00", "10:53"), _sec("M", "10:52", "11:40"))

    def test_halves_of_the_term_never_clash(self):
        first = _sec(
            "MW",
            "10:00",
            "11:15",
            start_date=date(2027, 1, 11),
            end_date=date(2027, 3, 1),
        )
        second = _sec(
            "MW",
            "10:00",
            "11:15",
            start_date=date(2027, 3, 2),
            end_date=date(2027, 5, 4),
        )
        assert not _clashes(first, second)

    def test_a_one_day_meeting_clashes_with_the_class_that_week(self):
        seminar = _sec(
            "T",
            "17:30",
            "19:00",
            start_date=date(2027, 2, 9),
            end_date=date(2027, 2, 9),
        )
        weekly = _sec("TR", "17:00", "18:15")
        assert _clashes(seminar, weekly)
        later = weekly.model_copy(
            update={"start_date": date(2027, 3, 1), "end_date": date(2027, 5, 4)}
        )
        assert not _clashes(seminar, later)


class TestScoreSchedule:
    @staticmethod
    def _sec(crn: str, days: str, start: str, end: str) -> Section:
        return Section(
            crn=crn,
            course_id="X",
            instructor="X",
            days=days,
            start_time=start,
            end_time=end,
        )

    def test_perfect_score(self):
        prefs = SchedulePreferences(earliest_time="09:00", latest_time="17:00")
        sections = [self._sec("A", "MWF", "10:00", "10:50")]
        score, warnings = _score_schedule(sections, prefs)
        assert score == 100.0
        assert warnings == []

    def test_early_penalty(self):
        prefs = SchedulePreferences(earliest_time="10:00", latest_time="17:00")
        sections = [self._sec("A", "MWF", "08:00", "08:50")]
        score, _ = _score_schedule(sections, prefs)
        assert score < 100.0

    def test_late_penalty(self):
        prefs = SchedulePreferences(earliest_time="08:00", latest_time="15:00")
        sections = [self._sec("A", "MWF", "16:00", "16:50")]
        score, _ = _score_schedule(sections, prefs)
        assert score < 100.0

    def test_non_preferred_day_penalty(self):
        prefs = SchedulePreferences(preferred_days=["M", "W", "F"])
        sections = [self._sec("A", "TR", "10:00", "11:15")]
        score, warnings = _score_schedule(sections, prefs)
        assert score < 100.0
        assert any("non-preferred" in w for w in warnings)

    def test_small_gap_warning(self):
        prefs = SchedulePreferences(min_gap_minutes=15)
        sections = [
            self._sec("A", "MWF", "09:00", "09:50"),
            self._sec("B", "MWF", "09:55", "10:45"),
        ]
        score, warnings = _score_schedule(sections, prefs)
        assert score < 100.0
        assert any("only" in w for w in warnings)

    def test_large_gap_warning(self):
        prefs = SchedulePreferences(max_gap_minutes=60)
        sections = [
            self._sec("A", "MWF", "08:00", "08:50"),
            self._sec("B", "MWF", "14:00", "14:50"),
        ]
        score, warnings = _score_schedule(sections, prefs)
        assert score < 100.0
        assert any("Large" in w for w in warnings)

    def test_score_never_negative(self):
        prefs = SchedulePreferences(earliest_time="18:00", latest_time="19:00")
        sections = [self._sec("A", "MWF", "08:00", "08:50")]
        score, _ = _score_schedule(sections, prefs)
        assert score >= 0.0


class TestScheduleService:
    def test_generates_non_conflicting_schedules(self, sample_sections, default_prefs):
        svc = ScheduleService()
        results = svc.generate_schedules(sample_sections, default_prefs).schedules
        assert len(results) > 0
        for sched in results:
            courses = {s.course_id for s in sched.sections}
            assert len(courses) == 2

    def test_respects_max_results(self, sample_sections, default_prefs):
        svc = ScheduleService()
        results = svc.generate_schedules(
            sample_sections, default_prefs, max_results=2
        ).schedules
        assert len(results) <= 2

    def test_results_sorted_by_score(self, sample_sections, default_prefs):
        svc = ScheduleService()
        results = svc.generate_schedules(sample_sections, default_prefs).schedules
        scores = [r.score for r in results]
        assert scores == sorted(scores, reverse=True)

    def test_one_section_per_course(self, sample_sections, default_prefs):
        svc = ScheduleService()
        results = svc.generate_schedules(sample_sections, default_prefs).schedules
        for sched in results:
            crns_by_course: dict[str, set[str]] = {}
            for s in sched.sections:
                crns_by_course.setdefault(s.course_id, set()).add(s.crn)
            assert all(len(crns) == 1 for crns in crns_by_course.values())

    def test_keeps_every_meeting_of_a_section(self, default_prefs):
        """A CRN with two meeting blocks is one choice, never two alternatives."""
        svc = ScheduleService()
        two_block_section = [
            _meeting("7273", "CIS2168", "M", "09:00", "10:50"),
            _meeting("7273", "CIS2168", "W", "11:00", "12:20"),
        ]
        results = svc.generate_schedules(two_block_section, default_prefs).schedules
        assert len(results) == 1
        assert results[0].sections == two_block_section

    def test_picks_each_meeting_set_together(self, default_prefs):
        svc = ScheduleService()
        sections = [
            _meeting("1", "CIS2168", "M", "09:00", "10:50"),
            _meeting("1", "CIS2168", "W", "11:00", "12:20"),
            _meeting("2", "CIS2168", "T", "09:00", "10:50"),
            _meeting("2", "CIS2168", "R", "11:00", "12:20"),
        ]
        results = svc.generate_schedules(sections, default_prefs).schedules
        assert len(results) == 2
        for sched in results:
            assert len(sched.sections) == 2
            assert len({s.crn for s in sched.sections}) == 1

    def test_schedules_lecture_and_lab_together(self, default_prefs):
        """A lab with its own CRN is a separate component, not a lecture alternative."""
        svc = ScheduleService()
        sections = [
            _meeting("41311", "CIS2107", "MWF", "10:00", "10:50", "Lecture"),
            _meeting("41315", "CIS2107", "W", "13:00", "14:50", "Laboratory"),
            _meeting("41317", "CIS2107", "F", "12:00", "13:50", "Laboratory"),
        ]
        results = svc.generate_schedules(sections, default_prefs).schedules
        assert len(results) == 2
        for sched in results:
            types = sorted(s.schedule_type for s in sched.sections)
            assert types == ["Laboratory", "Lecture"]

    def test_meetings_of_the_same_section_never_conflict(self, default_prefs):
        svc = ScheduleService()
        overlapping_blocks = [
            _meeting("5", "CIS1001", "T", "09:00", "10:00"),
            _meeting("5", "CIS1001", "T", "09:30", "10:30"),
        ]
        results = svc.generate_schedules(overlapping_blocks, default_prefs).schedules
        assert len(results) == 1

    def test_all_conflicting_returns_empty(self, conflicting_sections, default_prefs):
        svc = ScheduleService()
        results = svc.generate_schedules(conflicting_sections, default_prefs).schedules
        assert results == []

    def test_empty_input(self, default_prefs):
        svc = ScheduleService()
        assert svc.generate_schedules([], default_prefs).schedules == []

    def test_single_course_single_section(self, default_prefs):
        svc = ScheduleService()
        sec = Section(
            crn="99",
            course_id="CIS9999",
            instructor="Solo",
            days="MWF",
            start_time="12:00",
            end_time="12:50",
        )
        results = svc.generate_schedules([sec], default_prefs).schedules
        assert len(results) == 1
        assert results[0].sections == [sec]


class TestScheduleOutcomes:
    def test_a_section_with_no_set_time_never_conflicts(self, default_prefs):
        svc = ScheduleService()
        sections = [
            _meeting("1", "CIS1001", "MW", "09:00", "10:15"),
            _meeting("2", "REL0811", "MW", "09:00", "10:15"),
            _meeting("3", "REL0811", "", None, None),
        ]
        results = svc.generate_schedules(sections, default_prefs)
        assert results.total == 1
        assert {s.crn for s in results.schedules[0].sections} == {"1", "3"}

    def test_a_section_with_no_set_time_scores_as_nothing(self):
        prefs = SchedulePreferences(earliest_time="09:00", latest_time="17:00")
        online = _meeting("A", "X", "", None, None)
        assert _score_schedule([online], prefs) == (100.0, [])

    def test_fewer_waitlists_rank_first(self, default_prefs):
        svc = ScheduleService()
        sections = [
            # The full section fits preferences better (no 7 AM start).
            _meeting("full", "CIS4517", "MW", "12:30", "13:45", seats_available=0),
            _meeting("open", "CIS4517", "MW", "07:00", "08:15", seats_available=9),
        ]
        results = svc.generate_schedules(sections, default_prefs)
        assert [s.sections[0].crn for s in results.schedules] == ["open", "full"]
        assert results.schedules[0].score < results.schedules[1].score

    def test_unknown_seats_count_as_open(self, default_prefs):
        svc = ScheduleService()
        sections = [
            _meeting("early", "CIS4517", "MW", "07:00", "08:15", seats_available=0),
            _meeting("unknown", "CIS4517", "MW", "12:30", "13:45"),
        ]
        results = svc.generate_schedules(sections, default_prefs)
        assert results.schedules[0].sections[0].crn == "unknown"

    def test_counts_every_schedule_past_the_limit(self, default_prefs):
        svc = ScheduleService()
        sections = [
            _meeting(str(n), "CIS1001", "M", f"{8 + n:02d}:00", f"{8 + n:02d}:50")
            for n in range(6)
        ]
        results = svc.generate_schedules(sections, default_prefs, max_results=2)
        assert len(results.schedules) == 2
        assert results.total == 6


class TestSameTimeSections:
    def test_sections_at_the_same_times_make_one_week(self, default_prefs):
        sections = [
            _meeting("1", "ENG0802", "TR", "09:30", "10:50", seats_available=2),
            _meeting("2", "ENG0802", "TR", "09:30", "10:50", seats_available=12),
            _meeting("3", "ENG0802", "TR", "09:30", "10:50", seats_available=0),
            _meeting("4", "ENG0802", "MW", "09:30", "10:50", seats_available=5),
        ]
        results = ScheduleService().generate_schedules(sections, default_prefs, 10)
        assert results.total == 2
        tr = next(s for s in results.schedules if s.sections[0].days == "TR")
        assert tr.sections[0].crn == "2"
        assert tr.alternatives == {"2": ["1", "3"]}

    def test_a_pattern_is_full_only_when_every_section_is(self, default_prefs):
        sections = [
            _meeting("full", "CIS1001", "TR", "09:30", "10:50", seats_available=0),
            _meeting("open", "CIS1001", "TR", "09:30", "10:50", seats_available=1),
        ]
        [schedule] = (
            ScheduleService().generate_schedules(sections, default_prefs).schedules
        )
        assert schedule.sections[0].crn == "open"


class TestComponents:
    def test_formats_of_the_main_meeting_are_alternatives(self, default_prefs):
        """MATH 1041 has Base Lecture and Lecture and Recitation sections; one is taken."""
        sections = [
            _meeting("1", "MATH1041", "TR", "09:50", "11:30", "main"),
            _meeting("2", "MATH1041", "MWF", "09:20", "10:30", "main"),
        ]
        results = ScheduleService().generate_schedules(sections, default_prefs)
        assert results.total == 2
        assert all(len(s.sections) == 1 for s in results.schedules)

    def test_a_one_off_meeting_is_not_scored(self):
        prefs = SchedulePreferences(earliest_time="09:00", latest_time="17:00")
        trip = Section(
            crn="A",
            course_id="X",
            instructor="X",
            days="FS",
            start_time="08:00",
            end_time="20:00",
            start_date=date(2027, 3, 12),
            end_date=date(2027, 3, 13),
        )
        assert _score_schedule([trip], prefs) == (100.0, [])


class TestSearch:
    @staticmethod
    def _random_plan(rng: random.Random) -> list[Section]:
        """Each section of a course at its own times, so every combination is a different week."""
        sections = []
        for course in range(4):
            slots = rng.sample(
                [(d, h) for d in ["MW", "TR", "MWF", "F", "T"] for h in range(8, 19)],
                rng.randint(1, 5),
            )
            for n, (days, start) in enumerate(slots):
                sections.append(
                    _meeting(
                        f"{course}-{n}",
                        f"C{course}",
                        days,
                        f"{start:02d}:00",
                        f"{start + 1:02d}:15",
                        seats_available=rng.choice([None, 0, 3, 20]),
                    )
                )
        return sections

    @staticmethod
    def _rank(sections: list[Section], prefs: SchedulePreferences) -> tuple:
        """What "best" means, worked out the slow way: fewest full sections,
        highest score, fewest days, shortest days."""
        minutes = {}
        for s in sections:
            start = int(s.start_time[:2]) * 60 + int(s.start_time[3:])
            end = int(s.end_time[:2]) * 60 + int(s.end_time[3:])
            for day in s.days:
                first, last = minutes.get(day, (start, end))
                minutes[day] = (min(first, start), max(last, end))
        return (
            sum(1 for s in sections if s.seats_available == 0),
            -round(_score_schedule(sections, prefs)[0], 2),
            len(minutes),
            sum(last - first for first, last in minutes.values()),
        )

    def test_finds_the_same_best_schedules_as_trying_every_one(self, default_prefs):
        rng = random.Random(7)
        svc = ScheduleService()
        for _ in range(60):
            plan = self._random_plan(rng)
            by_course: dict[str, list[Section]] = {}
            for s in plan:
                by_course.setdefault(s.course_id, []).append(s)
            every = [
                self._rank(list(combo), default_prefs)
                for combo in itertools.product(*by_course.values())
                if not any(_clashes(a, b) for a, b in itertools.combinations(combo, 2))
            ]
            results = svc.generate_schedules(plan, default_prefs, 3)
            got = [self._rank(r.sections, default_prefs) for r in results.schedules]
            assert results.total == len(every)
            assert got == sorted(every)[:3]

    def test_stops_counting_at_the_time_limit(self, default_prefs):
        ticks = itertools.count(step=COUNT_SECONDS)
        svc = ScheduleService(clock=lambda: float(next(ticks)))
        sections = [
            _meeting(f"{c}-{n}", f"C{c}", "M", f"{8 + n:02d}:00", f"{8 + n:02d}:30")
            for c in range(6)
            for n in range(12)
        ]
        results = svc.generate_schedules(sections, default_prefs)
        assert results.total_complete is False
