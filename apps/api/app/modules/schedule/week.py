"""What a week is like: its days, hours and gaps, and what to warn about."""

from __future__ import annotations

import itertools
from datetime import date

from app.modules.schedule.offerings import DAY_LETTERS, Block, Offering
from app.modules.schedule.schemas import WeekStats

# Moving between campuses (Main to Health Sciences or Center City) takes
# about this long.
CAMPUS_CHANGE_MINUTES = 60
# A section meeting over fewer days than this runs for part of the term,
# like a 7-week course.
PART_OF_TERM_DAYS = 70


def week_stats(sections: list[Offering]) -> WeekStats:
    weekly = [b for o in sections for b in o.weekly_blocks]
    by_day = _by_day(weekly)
    in_person = _by_day([b for b in weekly if not b.virtual])
    between = longest = 0
    for blocks in by_day.values():
        reach = blocks[0].end
        for b in blocks[1:]:
            gap = b.start - reach
            if gap > 0:
                between += gap
                longest = max(longest, gap)
            reach = max(reach, b.end)
    return WeekStats(
        days_on_campus=[d for d in DAY_LETTERS if d in in_person],  # type: ignore[misc]
        days_with_classes=[d for d in DAY_LETTERS if d in by_day],  # type: ignore[misc]
        earliest_start=min((b.start for b in weekly), default=None),
        latest_end=max((b.end for b in weekly), default=None),
        minutes_between_classes=between,
        longest_gap=longest,
        online=any(o.untimed for o in sections),
        part_of_term=any(_runs_part_of_term(o) for o in sections),
        tight_campus_change=any(
            a.campus != b.campus and b.start - a.end < CAMPUS_CHANGE_MINUTES
            for blocks in in_person.values()
            for a, b in itertools.pairwise(blocks)
        ),
    )


def _by_day(blocks: list[Block]) -> dict[str, list[Block]]:
    by_day: dict[str, list[Block]] = {}
    for b in blocks:
        for day in b.days:
            by_day.setdefault(day, []).append(b)
    for day_blocks in by_day.values():
        day_blocks.sort(key=lambda b: b.start)
    return by_day


def _runs_part_of_term(section: Offering) -> bool:
    dates: list[date] = [
        d for b in section.weekly_blocks for d in (b.start_date, b.end_date) if d
    ]
    return bool(dates) and (max(dates) - min(dates)).days < PART_OF_TERM_DAYS
