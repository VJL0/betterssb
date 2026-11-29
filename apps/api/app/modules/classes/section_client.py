"""Banner's public section lookups, which need no student login.

One section comes from the JSON behind Browse Classes' "Instructor/Meeting
Times" tab: with `first=first` it adds the whole section, live seat counts
included. Many come from one class search by CRN, whose rows have the same
fields and counts (reverse-engineering/guest-requests).
"""

from __future__ import annotations

import asyncio
import html
import logging
import re
from dataclasses import dataclass
from typing import Any

import httpx2

from app.modules.classes.client import REQUEST_TIMEOUT_SECONDS, TEMPLE_SSB_BASE_URL
from app.modules.classes.seats import seats_left

logger = logging.getLogger(__name__)

SECTION_PATH = "/searchResults/getFacultyMeetingTimes"
SEARCH_PATH = "/searchResults/searchResults"
# Banner's most rows per page.
SEARCH_PAGE_SIZE = 500
# txt_keywordany also matches course numbers (CRN 8065 finds GUS 8065 too), so
# a search returns a few extra rows; 100 CRNs leaves room for them on a page.
CRNS_PER_SEARCH = 100
# Each check run reads every watched CRN; Banner is shared with all of Temple.
MAX_CONCURRENT_REQUESTS = 5
_banner_slots = asyncio.Semaphore(MAX_CONCURRENT_REQUESTS)
# Banner has no "not found" answer: for a CRN the term lacks, building the
# section from null fails with a 500 that says so.
_NULL_SECTION_ERROR = re.compile(r"SectionDecorator.*for \[null\]", re.DOTALL)


class SectionUnavailable(Exception):
    """Banner didn't answer, or answered with something other than the section."""


class SectionNotFound(Exception):
    """Banner has no section with this CRN in the term."""


@dataclass(frozen=True)
class Enrollment:
    """Banner's counts. Negative seats mean over-enrolled, never open."""

    seats_available: int
    maximum_enrollment: int
    wait_count: int
    wait_capacity: int
    wait_available: int

    @property
    def is_open(self) -> bool:
        return self.seats_available > 0


@dataclass(frozen=True)
class BannerSection:
    title: str
    subject: str
    subject_description: str
    course_number: str
    section: str
    enrollment: Enrollment


def parse_section(body: Any) -> BannerSection:
    """The `section` of a `first=first` answer."""
    try:
        return parse_section_row(body["section"])
    except (KeyError, TypeError) as exc:
        raise SectionUnavailable("Banner returned an unexpected section") from exc


def parse_section_row(section: Any) -> BannerSection:
    """A section as both lookups give it. Its text is HTML-escaped."""
    try:
        return BannerSection(
            title=html.unescape(section["courseTitle"]),
            subject=section["subject"],
            subject_description=html.unescape(section["subjectDescription"]),
            course_number=section["courseNumber"],
            section=section["sequenceNumber"],
            enrollment=Enrollment(
                seats_available=seats_left(
                    section["seatsAvailable"], section["crossListAvailable"]
                ),
                maximum_enrollment=section["maximumEnrollment"],
                wait_count=section["waitCount"],
                wait_capacity=section["waitCapacity"],
                wait_available=section["waitAvailable"],
            ),
        )
    except (KeyError, TypeError) as exc:
        raise SectionUnavailable("Banner returned an unexpected section") from exc


def _is_missing_section(error: httpx2.HTTPError) -> bool:
    return isinstance(error, httpx2.HTTPStatusError) and bool(
        _NULL_SECTION_ERROR.search(error.response.text)
    )


class BannerSectionClient:
    def __init__(
        self,
        base_url: str = TEMPLE_SSB_BASE_URL,
        *,
        transport: httpx2.AsyncBaseTransport | None = None,
    ) -> None:
        self._base_url = base_url.rstrip("/")
        self._transport = transport

    def _session(self) -> httpx2.AsyncClient:
        return httpx2.AsyncClient(
            base_url=self._base_url,
            timeout=REQUEST_TIMEOUT_SECONDS,
            transport=self._transport,
        )

    async def section(self, term: str, crn: str) -> BannerSection:
        async with _banner_slots, self._session() as session:
            try:
                response = await session.get(
                    SECTION_PATH,
                    params={
                        "term": term,
                        "courseReferenceNumber": crn,
                        "first": "first",
                    },
                )
                response.raise_for_status()
                body = response.json()
            except httpx2.HTTPError as exc:
                if _is_missing_section(exc):
                    raise SectionNotFound from exc
                logger.warning("Banner %s failed for %s: %s", SECTION_PATH, crn, exc)
                raise SectionUnavailable from exc
            except ValueError as exc:
                raise SectionUnavailable("Banner didn't answer with JSON") from exc
        return parse_section(body)

    async def sections(self, term: str, crns: list[str]) -> dict[str, BannerSection]:
        """Many sections of one term by CRN, two requests per 100 CRNs instead
        of one per CRN. A CRN the term lacks is left out."""
        batches = [
            crns[start : start + CRNS_PER_SEARCH]
            for start in range(0, len(crns), CRNS_PER_SEARCH)
        ]
        found: dict[str, BannerSection] = {}
        for batch in await asyncio.gather(
            *(self._search(term, batch) for batch in batches)
        ):
            found.update(batch)
        return found

    async def _search(self, term: str, crns: list[str]) -> dict[str, BannerSection]:
        async with _banner_slots, self._session() as session:
            try:
                picked = await session.post("/term/search", data={"term": term})
                picked.raise_for_status()
                rows = await _search_rows(
                    session, {"txt_term": term, "txt_keywordany": " ".join(crns)}
                )
            except (httpx2.HTTPError, ValueError) as exc:
                logger.warning("Banner %s failed for %s: %s", SEARCH_PATH, term, exc)
                raise SectionUnavailable from exc
        wanted = set(crns)
        return {
            row["courseReferenceNumber"]: parse_section_row(row)
            for row in rows
            if row.get("courseReferenceNumber") in wanted
        }


async def _search_rows(
    session: httpx2.AsyncClient, params: dict[str, str]
) -> list[dict[str, Any]]:
    """Every row of a search. Later pages come from the same session, which
    keeps the search's results."""
    rows: list[dict[str, Any]] = []
    while True:
        page = {"pageOffset": str(len(rows))} if rows else {}
        response = await session.get(
            SEARCH_PATH,
            params={**params, **page, "pageMaxSize": str(SEARCH_PAGE_SIZE)},
        )
        response.raise_for_status()
        body = response.json()
        if not isinstance(body, dict) or not isinstance(body.get("data"), list):
            raise SectionUnavailable("Banner returned an unexpected search response")
        rows += body["data"]
        if not body["data"] or len(rows) >= (body.get("totalCount") or 0):
            return rows
