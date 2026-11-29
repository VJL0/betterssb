from __future__ import annotations

import asyncio
import hashlib
import html
import json
from collections.abc import Awaitable, Callable
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from typing import Any

from pydantic import TypeAdapter

from app.core.cache import (
    ONE_DAY_SECONDS,
    Cache,
    cache_claim,
    cache_delete,
    cache_get,
    cache_set,
)
from app.modules.classes.client import (
    BannerClassSearchClient,
    ClassSearchUnavailable,
    SearchFilters,
)
from app.modules.classes.schemas import (
    ClassSearchResult,
    CodeDescription,
    SectionSummary,
)
from app.modules.classes.seats import seats_left
from app.modules.classes.section_client import BannerSectionClient, SectionNotFound

# Seats change by the minute during registration, so a search is asked again
# once it's a minute old, by one request while the others get the last answer.
SEARCH_FRESH_FOR = timedelta(seconds=60)
# The last answer is kept this long to show while Banner isn't responding.
SEARCH_KEPT_SECONDS = 15 * 60
# About as long as a slow search takes, so a crashed request can't hold it longer.
SEARCH_LOCK_SECONDS = 20
# A search nobody has answered yet waits this long on the request asking
# Banner, then asks Banner itself.
SEARCH_WAIT_SECONDS = 10
SEARCH_POLL_SECONDS = 0.5
# A newly published term shows within the hour; other lookups change by the term.
TERMS_TTL_SECONDS = 60 * 60
LOOKUP_TTL_SECONDS = ONE_DAY_SECONDS
# A CRN Banner says isn't in the term is remembered briefly, so a typo asked
# about again doesn't reach Banner, while a section added mid-term still shows.
MISSING_SECTION_TTL_SECONDS = 5 * 60
_MISSING_SECTION = "missing"
MAX_TERMS = 10
CACHE_PREFIX = "classes:"

_code_descriptions = TypeAdapter(list[CodeDescription])

Sleep = Callable[[float], Awaitable[None]]


def _unescape(value: Any) -> Any:
    """Banner HTML-escapes text ("Computer &amp; Information Science")."""
    if isinstance(value, str):
        return html.unescape(value)
    if isinstance(value, list):
        return [_unescape(v) for v in value]
    if isinstance(value, dict):
        return {k: _unescape(v) for k, v in value.items()}
    return value


def _with_seats_left(section: dict[str, Any]) -> dict[str, Any]:
    seats = seats_left(
        section.get("seatsAvailable", 0), section.get("crossListAvailable")
    )
    reserved = (section.get("reservedSeatSummary") or {}).get(
        "seatsAvailableReserved"
    ) or 0
    return {
        **section,
        "seatsAvailable": seats,
        "reservedSeatsAvailable": min(max(reserved, 0), max(seats, 0)),
    }


def _is_missing_marker(cached: bytes | str) -> bool:
    """Redis answers with bytes unless decoding is turned on."""
    text = cached.decode() if isinstance(cached, bytes) else cached
    return text == _MISSING_SECTION


def _search_key(filters: SearchFilters) -> str:
    digest = hashlib.sha256(
        json.dumps(asdict(filters), sort_keys=True).encode()
    ).hexdigest()
    return f"{CACHE_PREFIX}search:{digest}"


def _is_fresh(result: ClassSearchResult) -> bool:
    return datetime.now(UTC) - result.fetched_at < SEARCH_FRESH_FOR


class ClassSearchService:
    """Banner's public class search, cached so repeat searches don't reach Banner.

    The cache is the only one in front of Banner's class data (the routes
    answer `no-store`), so a search is never older than `SEARCH_FRESH_FOR`
    unless Banner is down, and every process shares it.
    """

    def __init__(
        self,
        client: BannerClassSearchClient,
        sections: BannerSectionClient,
        cache: Cache | None,
        sleep: Sleep = asyncio.sleep,
    ) -> None:
        self._client = client
        self._sections = sections
        self._cache = cache
        self._sleep = sleep

    async def terms(self) -> list[CodeDescription]:
        return await self._lookup(
            f"{CACHE_PREFIX}terms",
            lambda: self._client.get_terms(MAX_TERMS),
            TERMS_TTL_SECONDS,
        )

    async def subjects(self, term: str, query: str = "") -> list[CodeDescription]:
        """Filtered here rather than by Banner: matching the code or name, in
        any case, gives Banner's own answer (reverse-engineering/guest-requests),
        and one cached list then serves every query."""
        subjects = await self._lookup(
            f"{CACHE_PREFIX}subjects:{term}", lambda: self._client.get_subjects(term)
        )
        wanted = query.strip().casefold()
        return [
            subject
            for subject in subjects
            if wanted in subject.code.casefold()
            or wanted in subject.description.casefold()
        ]

    async def attributes(self) -> list[CodeDescription]:
        return await self._every_term_lookup("attribute")

    async def campuses(self) -> list[CodeDescription]:
        return await self._every_term_lookup("campus")

    async def parts_of_term(self, term: str) -> list[CodeDescription]:
        return await self._lookup(
            f"{CACHE_PREFIX}partOfTerm:{term}",
            lambda: self._client.get_parts_of_term(term),
        )

    async def search(self, filters: SearchFilters) -> ClassSearchResult:
        """Banner's answer from the last minute, asked for by one request at a
        time, so a crowd searching the same course sends Banner one search.

        Raises:
            ClassSearchUnavailable: Banner didn't answer and there's no earlier
                answer to show instead.
        """
        key = _search_key(filters)
        lock = f"{key}:lock"
        for _ in range(int(SEARCH_WAIT_SECONDS / SEARCH_POLL_SECONDS)):
            kept = await self._kept_search(key)
            if kept and _is_fresh(kept):
                return kept
            # Without the cache there's nothing to share, so each request asks.
            if await cache_claim(
                self._cache, lock, SEARCH_LOCK_SECONDS, claimed_if_down=True
            ):
                try:
                    return await self._search_banner(filters, key, kept)
                finally:
                    await cache_delete(self._cache, lock)
            # Another request is asking Banner; until it answers, the last
            # answer is a few seconds past fresh.
            if kept:
                return kept
            await self._sleep(SEARCH_POLL_SECONDS)
        return await self._search_banner(filters, key, None)

    async def _kept_search(self, key: str) -> ClassSearchResult | None:
        cached = await cache_get(self._cache, key)
        return ClassSearchResult.model_validate_json(cached) if cached else None

    async def _search_banner(
        self, filters: SearchFilters, key: str, kept: ClassSearchResult | None
    ) -> ClassSearchResult:
        try:
            body = _unescape(await self._client.search(filters))
        except ClassSearchUnavailable:
            if kept:
                return kept.model_copy(update={"stale": True})
            raise
        result = ClassSearchResult(
            total_count=body.get("totalCount") or 0,
            sections=[_with_seats_left(section) for section in body.get("data") or []],
            fetched_at=datetime.now(UTC),
        )
        # Banner sometimes answers with nothing for a moment (an instructor
        # lookup coming back empty); a cached miss would hide real sections.
        if result.sections:
            await cache_set(
                self._cache,
                key,
                result.model_dump_json(by_alias=True),
                SEARCH_KEPT_SECONDS,
            )
        return result

    async def section(self, term: str, crn: str) -> SectionSummary:
        """The course `crn` belongs to in `term`.

        Raises:
            SectionNotFound: Banner has no such CRN in the term.
            SectionUnavailable: Banner didn't answer.
        """
        key = f"{CACHE_PREFIX}section:{term}:{crn}"
        if cached := await cache_get(self._cache, key):
            if _is_missing_marker(cached):
                raise SectionNotFound
            return SectionSummary.model_validate_json(cached)
        try:
            section = await self._sections.section(term, crn)
        except SectionNotFound:
            await cache_set(
                self._cache, key, _MISSING_SECTION, MISSING_SECTION_TTL_SECONDS
            )
            raise
        summary = SectionSummary(
            crn=crn,
            title=section.title,
            subject=section.subject,
            course_number=section.course_number,
            section=section.section,
        )
        await cache_set(
            self._cache, key, summary.model_dump_json(by_alias=True), LOOKUP_TTL_SECONDS
        )
        return summary

    async def _every_term_lookup(self, lookup: str) -> list[CodeDescription]:
        return await self._lookup(
            f"{CACHE_PREFIX}{lookup}", lambda: self._client.get_lookup(lookup)
        )

    async def _lookup(
        self, key: str, fetch, ttl: int = LOOKUP_TTL_SECONDS
    ) -> list[CodeDescription]:
        if cached := await cache_get(self._cache, key):
            return _code_descriptions.validate_json(cached)
        items = _code_descriptions.validate_python(_unescape(await fetch()))
        await cache_set(
            self._cache, key, _code_descriptions.dump_json(items).decode(), ttl
        )
        return items
