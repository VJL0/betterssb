from __future__ import annotations

import itertools
import random

from app.modules.classes.schemas import ClassSection
from app.modules.schedule.offerings import offering
from app.modules.schedule.search import (
    COUNT_SECONDS,
    Deadline,
    best,
    count,
    prepare,
)
from tests.unit.schedule_sections import meeting, section

NO_LIMIT = 60.0


def weeks(*sections: ClassSection, limit: int = 50):
    search = prepare([offering(s) for s in sections])
    return best(search, limit, Deadline(NO_LIMIT)), count(search, Deadline(NO_LIMIT))


def crns(week) -> list[str]:
    return sorted(c.first.crn for c in week.choices)


def clashes(a, b) -> bool:
    """Whether two meetings of different courses can't both be taken."""
    _, (total, _) = weeks(section("1", "AAA1000", a), section("2", "BBB1000", b))
    return total == 0


class TestClashes:
    def test_on_different_days_never(self):
        assert not clashes(
            meeting("MWF", "0900", "0950"), meeting("TR", "0900", "0950")
        )

    def test_overlapping_on_a_shared_day(self):
        assert clashes(meeting("MWF", "0900", "0950"), meeting("MWF", "0930", "1020"))

    def test_back_to_back_never(self):
        assert not clashes(
            meeting("MWF", "0900", "0950"), meeting("MWF", "0950", "1040")
        )

    def test_contained(self):
        assert clashes(meeting("T", "0800", "1100"), meeting("T", "0900", "1000"))

    def test_by_the_minute(self):
        assert not clashes(meeting("M", "0900", "1052"), meeting("M", "1053", "1140"))
        assert clashes(meeting("M", "0900", "1053"), meeting("M", "1052", "1140"))

    def test_halves_of_the_term_never(self):
        first = meeting(
            "MW", "1000", "1115", start_date="01/11/2027", end_date="03/01/2027"
        )
        second = meeting(
            "MW", "1000", "1115", start_date="03/02/2027", end_date="05/04/2027"
        )
        assert not clashes(first, second)

    def test_a_one_day_meeting_only_on_its_day(self):
        seminar = meeting(
            "T", "1730", "1900", start_date="02/09/2027", end_date="02/09/2027"
        )
        assert clashes(seminar, meeting("TR", "1700", "1815"))
        later = meeting(
            "TR", "1700", "1815", start_date="03/01/2027", end_date="05/04/2027"
        )
        assert not clashes(seminar, later)

    def test_a_section_with_no_set_time_never(self):
        assert not clashes(meeting("", None, None), meeting("MW", "0900", "1015"))


class TestParts:
    def test_takes_one_section_of_each_part(self):
        found, (total, complete) = weeks(
            section("41311", "CIS2107", meeting("MWF", "1000", "1050")),
            section(
                "41315",
                "CIS2107",
                meeting("W", "1300", "1450"),
                schedule_type="Laboratory",
            ),
            section(
                "41317",
                "CIS2107",
                meeting("F", "1200", "1350"),
                schedule_type="Laboratory",
            ),
        )
        assert (total, complete) == (2, True)
        assert all(len(w.choices) == 2 for w in found)

    def test_formats_of_the_main_meeting_are_alternatives(self):
        """MATH 1041 has Base Lecture and Lecture and Recitation sections; one is taken."""
        found, (total, _) = weeks(
            section(
                "1",
                "MATH1041",
                meeting("TR", "0950", "1130"),
                schedule_type="Base Lecture",
            ),
            section(
                "2",
                "MATH1041",
                meeting("MWF", "0920", "1030"),
                schedule_type="Lecture and Recitation",
            ),
        )
        assert total == 2
        assert all(len(w.choices) == 1 for w in found)

    def test_meetings_of_one_section_never_clash_with_each_other(self):
        _, (total, _) = weeks(
            section(
                "5",
                "CIS1001",
                meeting("T", "0900", "1000"),
                meeting("T", "0930", "1030"),
            )
        )
        assert total == 1


class TestSameTime:
    def test_sections_at_the_same_times_make_one_week(self):
        found, (total, _) = weeks(
            section("1", "ENG0802", meeting("TR", "0930", "1050"), seats=2),
            section("2", "ENG0802", meeting("TR", "0930", "1050"), seats=12),
            section("3", "ENG0802", meeting("TR", "0930", "1050"), seats=0),
            section("4", "ENG0802", meeting("MW", "0930", "1050"), seats=5),
        )
        assert total == 2
        tr = next(w for w in found if w.choices[0].first.blocks[0].days == "TR")
        assert [o.crn for o in tr.choices[0].sections] == ["2", "1", "3"]

    def test_a_week_is_full_only_when_every_section_at_its_times_is(self):
        [week], _ = weeks(
            section("1", "CIS1001", meeting(), seats=0),
            section("2", "CIS1001", meeting(), seats=1),
        )
        assert week.full == 0
        assert week.choices[0].first.crn == "2"


class TestRanking:
    def test_fewer_waitlists_first_even_over_a_better_score(self):
        found, _ = weeks(
            section("full", "CIS4517", meeting("MW", "1230", "1345"), seats=0),
            section("open", "CIS4517", meeting("MW", "0700", "0815"), seats=9),
        )
        assert [w.choices[0].first.crn for w in found] == ["open", "full"]
        assert found[0].score < found[1].score

    def test_a_one_off_meeting_is_not_scored(self):
        trip = meeting(
            "FS", "0600", "2300", start_date="03/12/2027", end_date="03/13/2027"
        )
        [week], _ = weeks(section("1", "CIS1001", meeting("MW", "1000", "1050"), trip))
        assert week.score == 100.0

    def test_counts_every_week_past_the_limit(self):
        sections = [
            section(str(n), "CIS1001", meeting("M", f"{8 + n:02d}00", f"{8 + n:02d}50"))
            for n in range(6)
        ]
        found, (total, complete) = weeks(*sections, limit=2)
        assert len(found) == 2
        assert (total, complete) == (6, True)

    def test_stops_counting_at_the_time_limit(self, monkeypatch):
        monkeypatch.setattr("app.modules.schedule.search.CLOCK_CHECK_EVERY", 1)
        ticks = itertools.count(step=COUNT_SECONDS)
        sections = [
            section(
                f"{c}{n:02d}",
                f"C{c}A1000",
                meeting("M", f"{8 + n:02d}00", f"{8 + n:02d}30"),
            )
            for c in range(6)
            for n in range(12)
        ]
        search = prepare([offering(s) for s in sections])
        _, complete = count(
            search, Deadline(COUNT_SECONDS, clock=lambda: float(next(ticks)))
        )
        assert complete is False


def _rank(sections: list[ClassSection]) -> tuple:
    """What "best" means, worked out the slow way: fewest full sections,
    highest score, fewest days, shortest days."""
    hours: dict[str, list[tuple[int, int]]] = {}
    penalty = 0.0
    for s in sections:
        t = s.meetings_faculty[0].meeting_time
        start = int(t.begin_time[:2]) * 60 + int(t.begin_time[2:])
        end = int(t.end_time[:2]) * 60 + int(t.end_time[2:])
        penalty += max(8 * 60 - start, 0) * 0.5 + max(end - 22 * 60, 0) * 0.5
        for day, flag in zip(
            "MTWRF",
            (t.monday, t.tuesday, t.wednesday, t.thursday, t.friday),
            strict=True,
        ):
            if flag:
                hours.setdefault(day, []).append((start, end))
    for day_hours in hours.values():
        day_hours.sort()
        for (_, end), (start, _) in itertools.pairwise(day_hours):
            gap = start - end
            penalty += 10 if gap < 10 else (gap - 120) * 0.1 if gap > 120 else 0
    return (
        sum(1 for s in sections if s.seats_available <= 0),
        -round(max(100 - penalty, 0), 2),
        len(hours),
        sum(max(e for _, e in h) - min(s for s, _ in h) for h in hours.values()),
    )


def test_finds_the_same_best_weeks_and_count_as_trying_every_one():
    rng = random.Random(7)
    for _ in range(60):
        by_course = {}
        for course in range(4):
            slots = rng.sample(
                [(d, h) for d in ["MW", "TR", "MWF", "F", "T"] for h in range(7, 19)],
                rng.randint(1, 5),
            )
            by_course[f"C{course}A1000"] = [
                section(
                    f"{course}{n:02d}",
                    f"C{course}A1000",
                    meeting(days, f"{hour:02d}00", f"{hour + 1:02d}15"),
                    seats=rng.choice([0, 3, 20]),
                )
                for n, (days, hour) in enumerate(slots)
            ]
        every = sorted(
            _rank(list(combo))
            for combo in itertools.product(*by_course.values())
            if not any(
                clashes(
                    a.meetings_faculty[0].meeting_time,
                    b.meetings_faculty[0].meeting_time,
                )
                for a, b in itertools.combinations(combo, 2)
            )
        )
        found, (total, complete) = weeks(*itertools.chain(*by_course.values()), limit=3)
        assert (total, complete) == (len(every), True)
        assert [
            _rank([o.section for c in w.choices for o in c.sections[:1]]) for w in found
        ] == every[:3]
