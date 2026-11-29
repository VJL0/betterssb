"""Every conflict-free week a plan's sections allow, counted and ranked.

Sections become choices: one per meeting pattern of a course component, so
sections at the same times (another instructor or room) make one week and
come back as each other's alternatives. A choice's meetings are a bitmask of
the minutes it holds in each stretch of the term, which makes a clash one
AND. A depth-first search takes one choice per component, smallest
components first, and leaves a branch at its first clash. The best schedules
come from a branch-and-bound pass; counting them all is a second pass that
stops at a time limit, since a first-year plan can allow millions.
"""

from __future__ import annotations

import functools
import heapq
import itertools
import operator
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from datetime import date, datetime, timedelta

from app.modules.schedule.schemas import (
    GeneratedSchedule,
    GeneratedScheduleList,
    SchedulePreferences,
    Section,
)

MINUTES_PER_DAY = 24 * 60
# Banner's meeting type for a meeting held online at a set time, which
# doesn't bring anyone to campus.
VIRTUAL_MEETING = "Virtual Meeting"
DAY_LETTERS = "MTWRFSU"
# A block shorter than this (a field trip, a one-evening seminar) isn't part
# of the weekly routine: it still clashes on its dates but isn't scored.
WEEKLY_MIN_DAYS = 14
# Ranking prunes hard, so it rarely needs long; counting can't prune.
SEARCH_SECONDS = 4.0
COUNT_SECONDS = 2.0
CLOCK_CHECK_EVERY = 1024

Clock = Callable[[], float]


class _OutOfTime(Exception):
    pass


class _Deadline:
    def __init__(self, seconds: float, clock: Clock) -> None:
        self._clock = clock
        self._ends = clock() + seconds
        self._steps = 0

    def tick(self) -> None:
        self._steps += 1
        if self._steps % CLOCK_CHECK_EVERY == 0 and self._clock() > self._ends:
            raise _OutOfTime


def _parse_time(t: str) -> datetime:
    return datetime.strptime(t, "%H:%M")


def _minutes(t: str) -> int:
    parsed = _parse_time(t)
    return parsed.hour * 60 + parsed.minute


def _is_timed(section: Section) -> bool:
    return bool(section.days and section.start_time and section.end_time)


def _is_weekly(section: Section) -> bool:
    if not (section.start_date and section.end_date):
        return True
    return (section.end_date - section.start_date).days >= WEEKLY_MIN_DAYS


def _routine(sections: Iterable[Section]) -> list[Section]:
    """The timed, weekly meetings: the ones a week is judged by."""
    return [s for s in sections if _is_timed(s) and _is_weekly(s)]


def _sections_on_day(sections: list[Section], day: str) -> list[Section]:
    return sorted(
        [s for s in sections if day.upper() in s.days.upper()],
        key=lambda s: _parse_time(s.start_time or ""),
    )


def _own_penalty(
    sections: list[Section], prefs: SchedulePreferences
) -> tuple[float, list[str]]:
    """What a section costs on its own: hours outside the preferred ones and
    days off the preferred list. Adds up across sections, so it bounds a
    schedule's score before the schedule is complete."""
    penalty = 0.0
    warnings: list[str] = []
    earliest = _parse_time(prefs.earliest_time or "08:00")
    latest = _parse_time(prefs.latest_time or "22:00")
    pref_days = {d.upper() for d in prefs.preferred_days or []}

    for section in _routine(sections):
        start = _parse_time(section.start_time or "")
        end = _parse_time(section.end_time or "")
        if start < earliest:
            penalty += (earliest - start).total_seconds() / 60 * 0.5
            warnings.append(f"{section.crn} starts before preferred earliest time")
        if end > latest:
            penalty += (end - latest).total_seconds() / 60 * 0.5
            warnings.append(f"{section.crn} ends after preferred latest time")
        if pref_days and (off_days := set(section.days.upper()) - pref_days):
            penalty += len(off_days) * 5
            warnings.append(f"{section.crn} meets on non-preferred day(s)")
    return penalty, warnings


def _gap_penalty(
    sections: list[Section], prefs: SchedulePreferences
) -> tuple[float, list[str]]:
    """Gaps between classes on the same day that are too short or too long."""
    penalty = 0.0
    warnings: list[str] = []
    max_gap = prefs.max_gap_minutes or 120
    min_gap = prefs.min_gap_minutes or 10
    routine = _routine(sections)

    for day in sorted({d for s in routine for d in s.days.upper()}):
        day_sections = _sections_on_day(routine, day)
        for current, following in itertools.pairwise(day_sections):
            # Gaps inside one section (lecture then its lab block) aren't the student's choice.
            if current.crn == following.crn:
                continue
            gap_min = (
                _parse_time(following.start_time or "")
                - _parse_time(current.end_time or "")
            ).total_seconds() / 60
            if gap_min < min_gap:
                penalty += 10
                warnings.append(
                    f"Gap between {current.crn} and {following.crn} is only {int(gap_min)} min"
                )
            elif gap_min > max_gap:
                penalty += (gap_min - max_gap) * 0.1
                warnings.append(
                    f"Large {int(gap_min)} min gap between {current.crn} and {following.crn}"
                )
    return penalty, warnings


def _score_schedule(
    sections: list[Section], prefs: SchedulePreferences
) -> tuple[float, list[str]]:
    """Score a schedule from 0-100 based on how well it matches preferences.

    Only timed weekly meetings count: a section with no set time has no hours
    to judge, and a one-off meeting isn't the student's week.
    """
    own, own_warnings = _own_penalty(sections, prefs)
    gaps, gap_warnings = _gap_penalty(sections, prefs)
    # A section with several meeting blocks can trip the same warning more than once.
    warnings = list(dict.fromkeys(own_warnings + gap_warnings))
    return max(100.0 - own - gaps, 0.0), warnings


def _campus_days(meetings: list[Section]) -> int:
    """The days the meetings bring a student to campus, one bit per day."""
    days = 0
    for m in _routine(meetings):
        if m.meeting_type == VIRTUAL_MEETING:
            continue
        for day in m.days.upper():
            if day in DAY_LETTERS:
                days |= 1 << DAY_LETTERS.index(day)
    return days


def _class_hours(meetings: list[Section]) -> tuple[tuple[int, int, int], ...]:
    """(day, start, end) of each weekly meeting, in minutes."""
    return tuple(
        (
            DAY_LETTERS.index(day),
            _minutes(m.start_time or ""),
            _minutes(m.end_time or ""),
        )
        for m in _routine(meetings)
        for day in m.days.upper()
        if day in DAY_LETTERS
    )


# Each day's first class start and last class end, as minutes; an empty day
# starts after it ends.
_Days = tuple[tuple[int, ...], tuple[int, ...]]
_NO_CLASSES: _Days = (
    (MINUTES_PER_DAY,) * len(DAY_LETTERS),
    (0,) * len(DAY_LETTERS),
)


def _with_hours(days: _Days, hours: tuple[tuple[int, int, int], ...]) -> _Days:
    if not hours:
        return days
    firsts, lasts = list(days[0]), list(days[1])
    for day, start, end in hours:
        firsts[day] = min(firsts[day], start)
        lasts[day] = max(lasts[day], end)
    return tuple(firsts), tuple(lasts)


def _week_span(days: _Days) -> int:
    """Minutes from each day's first class to its last, summed: how long the
    week keeps a student at school. Only grows as classes are added."""
    return sum(max(last - first, 0) for first, last in zip(*days, strict=True))


def _is_full(meetings: list[Section]) -> bool:
    seats = meetings[0].seats_available
    return seats is not None and seats <= 0


class _Calendar:
    """Splits the term at every block's first day and the day after its
    last, so within each stretch the same blocks meet every week."""

    def __init__(self, sections: list[Section]) -> None:
        self._cuts = sorted(
            {
                day
                for s in sections
                if s.start_date and s.end_date
                for day in (s.start_date, s.end_date + timedelta(days=1))
            }
        )

    def _stretches(self, start: date | None, end: date | None) -> range:
        if not (start and end):
            return range(len(self._cuts) + 1)
        first = self._cuts.index(start) + 1
        last = self._cuts.index(end + timedelta(days=1))
        return range(first, last + 1)

    def mask(self, sections: list[Section]) -> int:
        """The minutes the blocks hold, one bit per minute of each day of each stretch."""
        held = 0
        for s in sections:
            if not _is_timed(s):
                continue
            start = _minutes(s.start_time or "")
            length = _minutes(s.end_time or "") - start
            if length <= 0:
                continue
            minutes = (1 << length) - 1
            days = [DAY_LETTERS.index(d) for d in s.days.upper() if d in DAY_LETTERS]
            for stretch in self._stretches(s.start_date, s.end_date):
                for day in days:
                    offset = (stretch * len(DAY_LETTERS) + day) * MINUTES_PER_DAY
                    held |= minutes << (offset + start)
        return held


@dataclass(frozen=True)
class _Choice:
    """Sections of one component that meet at the same times."""

    meetings: list[Section]
    """The blocks of the first CRN, the one with the most open seats."""
    crns: list[str]
    mask: int
    days: int
    """Days on campus, one bit per day."""
    hours: tuple[tuple[int, int, int], ...]
    full: bool
    penalty: float


@dataclass(frozen=True)
class _Search:
    components: list[list[_Choice]]
    """Fewest choices first, so clashes cut the search early."""
    least_full: list[int]
    """For each depth, the fewest full sections the remaining components can add."""
    least_penalty: list[float]
    forced_days: list[int]
    """For each depth, the days on campus every choice of some remaining component brings."""


def _blocks_by_crn(sections: list[Section]) -> dict[str, list[Section]]:
    by_crn: dict[str, list[Section]] = {}
    for section in sections:
        by_crn.setdefault(section.crn, []).append(section)
    return by_crn


def _pattern(blocks: list[Section]) -> tuple:
    return tuple(
        sorted(
            (
                b.days.upper(),
                b.start_time or "",
                b.end_time or "",
                b.start_date or date.min,
                b.end_date or date.min,
                b.meeting_type,
            )
            for b in blocks
        )
    )


def _seat_order(blocks: list[Section]) -> tuple[bool, int, str]:
    seats = blocks[0].seats_available
    return (_is_full(blocks), -(seats if seats is not None else 0), blocks[0].crn)


def _choices(
    sections: list[Section], calendar: _Calendar, prefs: SchedulePreferences
) -> list[list[_Choice]]:
    """One list per course component (see `Section.component`), each holding
    the component's meeting patterns."""
    patterns: dict[tuple[str, str], dict[tuple, list[list[Section]]]] = {}
    for blocks in _blocks_by_crn(sections).values():
        key = (blocks[0].course_id, blocks[0].component)
        patterns.setdefault(key, {}).setdefault(_pattern(blocks), []).append(blocks)

    components = []
    for by_pattern in patterns.values():
        choices = []
        for same_time in by_pattern.values():
            same_time.sort(key=_seat_order)
            best = same_time[0]
            choices.append(
                _Choice(
                    meetings=best,
                    crns=[blocks[0].crn for blocks in same_time],
                    mask=calendar.mask(best),
                    days=_campus_days(best),
                    hours=_class_hours(best),
                    full=_is_full(best),
                    penalty=_own_penalty(best, prefs)[0],
                )
            )
        # Good weeks early make the bound in `_best` cut sooner.
        choices.sort(key=lambda c: (c.full, c.penalty, c.days.bit_count(), c.crns[0]))
        components.append(choices)
    return components


def _plan_search(components: list[list[_Choice]]) -> _Search:
    ordered = sorted(components, key=len)
    least_full = [0] * (len(ordered) + 1)
    least_penalty = [0.0] * (len(ordered) + 1)
    forced_days = [0] * (len(ordered) + 1)
    for depth in range(len(ordered) - 1, -1, -1):
        choices = ordered[depth]
        least_full[depth] = least_full[depth + 1] + min(int(c.full) for c in choices)
        least_penalty[depth] = least_penalty[depth + 1] + min(
            c.penalty for c in choices
        )
        forced_days[depth] = forced_days[depth + 1] | functools.reduce(
            operator.and_, (c.days for c in choices)
        )
    return _Search(ordered, least_full, least_penalty, forced_days)


# Worse schedules sort lower: more full sections, a lower score, more days on
# campus, longer days, then found later.
_Rank = tuple[int, float, int, int, int]


def _best(
    search: _Search,
    prefs: SchedulePreferences,
    limit: int,
    deadline: _Deadline,
) -> list[tuple[_Rank, list[_Choice]]]:
    """The `limit` best schedules: fewest full sections, then highest score,
    then fewest days on campus and shortest days, which settle the many
    weeks a plan of popular courses has with a perfect score.

    A branch is left once even its best possible finish (the fewest full
    sections and smallest penalties each remaining component offers, the
    days every remaining component brings, and days no longer than they
    are) can't beat the worst schedule kept.
    """
    kept: list[tuple[_Rank, list[_Choice]]] = []
    found = 0
    depth_count = len(search.components)

    def visit(
        depth: int,
        held: int,
        days: int,
        hours: _Days,
        full: int,
        penalty: float,
        picks: list[_Choice],
    ):
        nonlocal found
        deadline.tick()
        if len(kept) == limit:
            best_full = full + search.least_full[depth]
            best_score = max(100.0 - penalty - search.least_penalty[depth], 0.0)
            fewest_days = (days | search.forced_days[depth]).bit_count()
            best = (-best_full, round(best_score, 2), -fewest_days, -_week_span(hours))
            if best <= kept[0][0][:4]:
                return
        if depth == depth_count:
            meetings = [m for choice in picks for m in choice.meetings]
            score = max(100.0 - penalty - _gap_penalty(meetings, prefs)[0], 0.0)
            found += 1
            rank = (
                -full,
                round(score, 2),
                -days.bit_count(),
                -_week_span(hours),
                -found,
            )
            entry = (rank, list(picks))
            if len(kept) < limit:
                heapq.heappush(kept, entry)
            elif entry[0] > kept[0][0]:
                heapq.heapreplace(kept, entry)
            return
        for choice in search.components[depth]:
            if choice.mask & held:
                continue
            picks.append(choice)
            visit(
                depth + 1,
                held | choice.mask,
                days | choice.days,
                _with_hours(hours, choice.hours),
                full + choice.full,
                penalty + choice.penalty,
                picks,
            )
            picks.pop()

    try:
        visit(0, 0, 0, _NO_CLASSES, 0, 0.0, [])
    except _OutOfTime:
        pass
    return sorted(kept, key=lambda entry: entry[0], reverse=True)


def _count(search: _Search, deadline: _Deadline) -> tuple[int, bool]:
    """Conflict-free schedules, and whether counting finished in time."""
    components = search.components
    last = len(components) - 1
    total = 0

    def visit(depth: int, held: int) -> None:
        nonlocal total
        deadline.tick()
        if depth == last:
            total += sum(1 for c in components[depth] if not c.mask & held)
            return
        for choice in components[depth]:
            if not choice.mask & held:
                visit(depth + 1, held | choice.mask)

    try:
        visit(0, 0)
    except _OutOfTime:
        return total, False
    return total, True


def _schedule(picks: list[_Choice], prefs: SchedulePreferences) -> GeneratedSchedule:
    meetings = [m for choice in picks for m in choice.meetings]
    score, warnings = _score_schedule(meetings, prefs)
    return GeneratedSchedule(
        sections=meetings,
        score=round(score, 2),
        warnings=warnings,
        alternatives={c.crns[0]: c.crns[1:] for c in picks if len(c.crns) > 1},
    )


class ScheduleService:
    """Constraint-based schedule generator."""

    def __init__(self, clock: Clock = time.monotonic) -> None:
        self._clock = clock

    def generate_schedules(
        self,
        sections: list[Section],
        preferences: SchedulePreferences,
        max_results: int = 5,
    ) -> GeneratedScheduleList:
        """The best `max_results` conflict-free schedules and how many there are.

        A schedule takes one section of each component of each course.
        Schedules that need fewer waitlists come first, since a full section
        may never open; then preference score, days on campus and time
        between classes.
        """
        calendar = _Calendar(sections)
        components = _choices(sections, calendar, preferences)
        if not components or any(not choices for choices in components):
            return GeneratedScheduleList(schedules=[], total=0)

        search = _plan_search(components)
        best = _best(
            search, preferences, max_results, _Deadline(SEARCH_SECONDS, self._clock)
        )
        total, complete = _count(search, _Deadline(COUNT_SECONDS, self._clock))
        return GeneratedScheduleList(
            schedules=[_schedule(picks, preferences) for _, picks in best],
            # Ranking can run out of time on a schedule counting then misses.
            total=max(total, len(best)),
            total_complete=complete,
        )
