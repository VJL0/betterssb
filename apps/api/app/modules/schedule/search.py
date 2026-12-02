"""Every conflict-free week the candidate sections allow, ranked and counted.

Sections become choices: one per meeting pattern of a course part, so
sections at the same times (another instructor or room) make one week and
are each other's alternatives. A choice's meetings are a bitmask of the
minutes it holds on each day of each stretch of the term, so two choices
clash when their masks share a bit, and every pair is checked once up
front. The search takes one choice per part, smallest parts first; each
pick narrows every later part to the choices that still fit, and a part
left empty ends the branch at once. The best weeks come from a
branch-and-bound pass, the count from a second pass that ends at the last
part with a popcount.
"""

from __future__ import annotations

import functools
import heapq
import itertools
import operator
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from datetime import timedelta

from app.modules.schedule.offerings import DAY_LETTERS, Block, Offering
from app.modules.schedule.schemas import MINUTES_PER_DAY

# Preferred hours and gaps. Outside them a week scores lower; the student's
# own hours are rules, which leave sections out instead.
EARLIEST_START = 8 * 60
LATEST_END = 22 * 60
MIN_GAP = 10
MAX_GAP = 2 * 60
MAX_SCORE = 100.0
# Both passes stop here and say so; the first-year plans in Spring 2027
# take well under a second.
SEARCH_SECONDS = 4.0
COUNT_SECONDS = 2.0
CLOCK_CHECK_EVERY = 1024

Clock = Callable[[], float]


class _OutOfTime(Exception):
    pass


class Deadline:
    def __init__(self, seconds: float, clock: Clock = time.monotonic) -> None:
        self._clock = clock
        self._ends = clock() + seconds
        self._steps = 0

    def tick(self) -> None:
        self._steps += 1
        if self._steps % CLOCK_CHECK_EVERY == 0 and self._clock() > self._ends:
            raise _OutOfTime


@dataclass(frozen=True)
class Choice:
    """Sections of one course part that meet at the same times."""

    sections: list[Offering]
    """Most seats anyone can take first; the first stands for the choice."""
    mask: int
    days: int
    """Days on campus, one bit per day."""
    hours: tuple[tuple[int, int, int], ...]
    """(day, start, end) of each weekly meeting."""
    full: bool
    penalty: float
    """What its hours cost the score on their own."""

    @property
    def first(self) -> Offering:
        return self.sections[0]


@dataclass(frozen=True)
class Search:
    parts: list[list[Choice]]
    """Fewest choices first, so clashes cut the search early."""
    fits: list[list[tuple[int, ...]]]
    """For the choice at `[depth][index]`, one bitset per later part of its
    choices that don't clash with it."""
    open_seats: list[int]
    """For each part, the bitset of its choices with a seat anyone can take."""
    least_penalty: list[float]
    """For each depth, the smallest penalties the remaining parts can add."""
    forced_days: list[int]
    """For each depth, the days every choice of some remaining part brings."""

    @property
    def possible(self) -> bool:
        return bool(self.parts) and all(self.parts)


@dataclass(frozen=True)
class Week:
    choices: list[Choice]
    score: float
    full: int


# The choices of each part from some depth on that still fit every pick,
# one bitset each, in part order.
_Open = tuple[int, ...]
# Worse weeks sort lower: more full sections, a lower score, more days on
# campus, longer days, then found later.
_Rank = tuple[int, float, int, int, int]
# Each day's first class start and last class end; an empty day starts after
# it ends.
_Span = tuple[tuple[int, ...], tuple[int, ...]]
_NO_CLASSES: _Span = (
    (MINUTES_PER_DAY,) * len(DAY_LETTERS),
    (0,) * len(DAY_LETTERS),
)


def prepare(candidates: list[Offering]) -> Search:
    calendar = _Calendar([b for o in candidates for b in o.blocks])
    by_part: dict[tuple[str, str], dict[tuple, list[Offering]]] = {}
    for o in candidates:
        pattern = tuple(sorted(b.key + (b.meeting_type,) for b in o.blocks))
        part = by_part.setdefault((o.course_id, o.component), {})
        part.setdefault(pattern, []).append(o)
    parts = sorted(
        (
            sorted(
                (_choice(same_time, calendar) for same_time in patterns.values()),
                # Good weeks early make the bound in `best` cut sooner.
                key=lambda c: (c.full, c.penalty, c.days.bit_count(), c.first.crn),
            )
            for patterns in by_part.values()
        ),
        key=len,
    )
    fits = [
        [
            tuple(
                _bitset(not choice.mask & other.mask for other in later)
                for later in parts[depth + 1 :]
            )
            for choice in choices
        ]
        for depth, choices in enumerate(parts)
    ]
    least_penalty = [0.0] * (len(parts) + 1)
    forced_days = [0] * (len(parts) + 1)
    for depth in range(len(parts) - 1, -1, -1):
        least_penalty[depth] = least_penalty[depth + 1] + min(
            c.penalty for c in parts[depth]
        )
        forced_days[depth] = forced_days[depth + 1] | functools.reduce(
            operator.and_, (c.days for c in parts[depth])
        )
    return Search(
        parts=parts,
        fits=fits,
        open_seats=[_bitset(not c.full for c in choices) for choices in parts],
        least_penalty=least_penalty,
        forced_days=forced_days,
    )


def best(search: Search, limit: int, deadline: Deadline) -> list[Week]:
    """The `limit` best weeks: fewest full sections, then highest score, then
    fewest days on campus and shortest days, which settle the many weeks a
    plan of popular courses has with a perfect score.

    A branch is left once even its best possible finish (a full section only
    where a remaining part has no open choice left, the smallest penalties
    and the days every remaining part brings, and days no longer than they
    are) can't beat the worst week kept.
    """
    if not search.possible:
        return []
    kept: list[tuple[_Rank, list[Choice]]] = []
    found = 0
    depth_count = len(search.parts)

    def visit(
        depth: int,
        open_: _Open,
        days: int,
        span: _Span,
        full: int,
        penalty: float,
        picks: list[Choice],
    ) -> None:
        nonlocal found
        deadline.tick()
        if len(kept) == limit:
            fewest_full = full + sum(
                1
                for o, seats in zip(open_, search.open_seats[depth:], strict=True)
                if not o & seats
            )
            best_score = max(MAX_SCORE - penalty - search.least_penalty[depth], 0.0)
            fewest_days = (days | search.forced_days[depth]).bit_count()
            bound = (-fewest_full, round(best_score, 2), -fewest_days, -_length(span))
            if bound <= kept[0][0][:4]:
                return
        if depth == depth_count:
            score = max(MAX_SCORE - penalty - _gap_penalty(picks), 0.0)
            found += 1
            rank = (-full, round(score, 2), -days.bit_count(), -_length(span), -found)
            if len(kept) < limit:
                heapq.heappush(kept, (rank, list(picks)))
            elif rank > kept[0][0]:
                heapq.heapreplace(kept, (rank, list(picks)))
            return
        choices = search.parts[depth]
        fits = search.fits[depth]
        for index in _indexes(open_[0]):
            later = _narrowed(open_, fits[index])
            if later is None:
                continue
            choice = choices[index]
            picks.append(choice)
            visit(
                depth + 1,
                later,
                days | choice.days,
                _with_hours(span, choice.hours),
                full + choice.full,
                penalty + choice.penalty,
                picks,
            )
            picks.pop()

    try:
        visit(0, _all_open(search), 0, _NO_CLASSES, 0, 0.0, [])
    except _OutOfTime:
        pass
    return [
        Week(choices=picks, score=rank[1], full=-rank[0])
        for rank, picks in sorted(kept, key=lambda entry: entry[0], reverse=True)
    ]


def count(search: Search, deadline: Deadline) -> tuple[int, bool]:
    """Conflict-free weeks, and whether counting finished in time.

    The weeks below a branch depend only on which choices of the remaining
    parts still fit, so a count is kept per set and reused: picks that leave
    the same choices open (two sections far from the rest of the week) are
    counted once. The last part's fitting choices are a popcount, so the
    walk stops one part short.
    """
    if not search.possible:
        return 0, True
    last = len(search.parts) - 1
    known: dict[_Open, int] = {}

    def weeks(depth: int, open_: _Open) -> int:
        if depth == last:
            return open_[0].bit_count()
        if (cached := known.get(open_)) is not None:
            return cached
        deadline.tick()
        fits = search.fits[depth]
        if depth == last - 1:
            found = sum(
                (open_[1] & fits[index][0]).bit_count() for index in _indexes(open_[0])
            )
        else:
            found = 0
            for index in _indexes(open_[0]):
                later = _narrowed(open_, fits[index])
                if later is not None:
                    found += weeks(depth + 1, later)
        known[open_] = found
        return found

    # Counted one first choice at a time, so a count cut short still says
    # how many weeks it got through.
    first = _all_open(search)
    if last == 0:
        return first[0].bit_count(), True
    total = 0
    try:
        for index in _indexes(first[0]):
            later = _narrowed(first, search.fits[0][index])
            if later is not None:
                total += weeks(1, later)
    except _OutOfTime:
        return total, False
    return total, True


class _Calendar:
    """Splits the term at every block's first day and the day after its last,
    so within each stretch the same blocks meet every week."""

    def __init__(self, blocks: list[Block]) -> None:
        self._cuts = sorted(
            {
                day
                for b in blocks
                if b.start_date and b.end_date
                for day in (b.start_date, b.end_date + timedelta(days=1))
            }
        )
        self._index = {day: index for index, day in enumerate(self._cuts)}

    def _stretches(self, block: Block) -> range:
        if not (block.start_date and block.end_date):
            return range(len(self._cuts) + 1)
        first = self._index[block.start_date] + 1
        last = self._index[block.end_date + timedelta(days=1)]
        return range(first, last + 1)

    def mask(self, blocks: Iterable[Block]) -> int:
        """One bit per minute of each day of each stretch the blocks hold."""
        held = 0
        for b in blocks:
            minutes = (1 << (b.end - b.start)) - 1
            for stretch in self._stretches(b):
                for day in b.days:
                    offset = (stretch * len(DAY_LETTERS) + DAY_LETTERS.index(day)) * (
                        MINUTES_PER_DAY
                    )
                    held |= minutes << (offset + b.start)
        return held


def _choice(same_time: list[Offering], calendar: _Calendar) -> Choice:
    sections = sorted(same_time, key=lambda o: (o.full, -o.seats, o.crn))
    first = sections[0]
    weekly = first.weekly_blocks
    return Choice(
        sections=sections,
        mask=calendar.mask(first.blocks),
        days=_campus_days(weekly),
        hours=tuple(
            (DAY_LETTERS.index(d), b.start, b.end) for b in weekly for d in b.days
        ),
        full=first.full,
        penalty=_own_penalty(weekly),
    )


def _campus_days(blocks: Iterable[Block]) -> int:
    days = 0
    for b in blocks:
        if not b.virtual:
            for d in b.days:
                days |= 1 << DAY_LETTERS.index(d)
    return days


def _own_penalty(blocks: Iterable[Block]) -> float:
    """What hours outside the preferred ones cost; adds up across sections,
    so it bounds a week's score before the week is complete."""
    return sum(
        max(EARLIEST_START - b.start, 0) * 0.5 + max(b.end - LATEST_END, 0) * 0.5
        for b in blocks
    )


def _gap_penalty(picks: list[Choice]) -> float:
    """Gaps between two sections' classes on the same day that are too short
    or too long. Gaps inside one section (a lecture, then its lab) aren't
    the student's choice."""
    by_day: dict[int, list[tuple[int, int, int]]] = {}
    for owner, choice in enumerate(picks):
        for day, start, end in choice.hours:
            by_day.setdefault(day, []).append((start, end, owner))
    penalty = 0.0
    for blocks in by_day.values():
        blocks.sort(key=lambda block: block[0])
        for (_, end, owner), (start, _, following) in itertools.pairwise(blocks):
            if owner == following:
                continue
            gap = start - end
            if gap < MIN_GAP:
                penalty += 10
            elif gap > MAX_GAP:
                penalty += (gap - MAX_GAP) * 0.1
    return penalty


def _with_hours(span: _Span, hours: tuple[tuple[int, int, int], ...]) -> _Span:
    if not hours:
        return span
    firsts, lasts = list(span[0]), list(span[1])
    for day, start, end in hours:
        firsts[day] = min(firsts[day], start)
        lasts[day] = max(lasts[day], end)
    return tuple(firsts), tuple(lasts)


def _length(span: _Span) -> int:
    """Minutes from each day's first class to its last, summed: how long the
    week keeps a student at school. Only grows as classes are added."""
    return sum(max(last - first, 0) for first, last in zip(*span, strict=True))


def _all_open(search: Search) -> _Open:
    return tuple((1 << len(choices)) - 1 for choices in search.parts)


def _narrowed(open_: _Open, fits: tuple[int, ...]) -> _Open | None:
    """The later parts' open choices once a choice is picked; None when one of
    them has nothing left, which ends the branch."""
    narrowed = tuple(o & f for o, f in zip(open_[1:], fits, strict=True))
    return None if 0 in narrowed else narrowed


def _indexes(bits: int) -> Iterator[int]:
    """The set bits of `bits`, lowest first, which is each part's choice order."""
    while bits:
        lowest = bits & -bits
        yield lowest.bit_length() - 1
        bits ^= lowest


def _bitset(flags: Iterable[bool]) -> int:
    return sum(1 << index for index, flag in enumerate(flags) if flag)
