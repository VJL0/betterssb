from __future__ import annotations

import json
from datetime import timedelta

import httpx2
import pytest

from app.modules.classes.client import (
    BannerClassSearchClient,
    ClassSearchUnavailable,
    SearchFilters,
)
from app.modules.classes.schemas import ClassSearchResult
from app.modules.classes.section_client import (
    BannerSectionClient,
    SectionNotFound,
    SectionUnavailable,
)
from app.modules.classes.service import (
    LOOKUP_TTL_SECONDS,
    MISSING_SECTION_TTL_SECONDS,
    SEARCH_FRESH_FOR,
    SEARCH_KEPT_SECONDS,
    SEARCH_POLL_SECONDS,
    SEARCH_WAIT_SECONDS,
    TERMS_TTL_SECONDS,
    ClassSearchService,
    Sleep,
)
from tests.conftest import FIXTURES_DIR
from tests.unit.test_section_client import UNKNOWN_CRN_ERROR_PAGE, section_answer

BASE_URL = "https://banner.example.edu/StudentRegistrationSsb/ssb"
KNOWN_CRN = "50067"


class MemoryCache:
    def __init__(self) -> None:
        self.values: dict[str, str] = {}
        self.ttls: dict[str, int] = {}

    async def get(self, name: str) -> str | None:
        return self.values.get(name)

    async def set(self, name: str, value: str, ex: int, nx: bool = False) -> bool:
        if nx and name in self.values:
            return False
        self.values[name] = value
        self.ttls[name] = ex
        return True

    async def delete(self, *names: str) -> None:
        for name in names:
            self.values.pop(name, None)
            self.ttls.pop(name, None)


class LockedCache(MemoryCache):
    """Another request holds every lock, as while it asks Banner."""

    async def set(self, name: str, value: str, ex: int, nx: bool = False) -> bool:
        if nx:
            return False
        return await super().set(name, value, ex)


class BytesCache(MemoryCache):
    """Answers like Redis without decoding: bytes, not str."""

    async def get(self, name: str) -> bytes | None:
        value = self.values.get(name)
        return value.encode() if value is not None else None


async def no_wait(seconds: float) -> None:
    pass


class FakeBanner:
    """Records requests and answers like Banner's public class search."""

    def __init__(
        self,
        search_body: object | None = None,
        status: int = 200,
        *,
        times_out: bool = False,
    ) -> None:
        self.requests: list[httpx2.Request] = []
        self.times_out = times_out
        self.search_body = search_body or json.loads(
            (FIXTURES_DIR / "class_search.json").read_text()
        )
        self.status = status
        self.sessions = 0

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        if self.times_out:
            raise httpx2.ReadTimeout("Banner took too long", request=request)
        if self.status != 200:
            return httpx2.Response(self.status)
        path = request.url.path
        if path.endswith("/term/search"):
            self.sessions += 1
            return httpx2.Response(
                200,
                json={"fwdURL": "/classSearch/classSearch"},
                headers={"Set-Cookie": f"JSESSIONID=s{self.sessions}; Path=/"},
            )
        if path.endswith("/searchResults/searchResults"):
            return httpx2.Response(200, json=self.search_body)
        if path.endswith("/searchResults/getFacultyMeetingTimes"):
            if request.url.params["courseReferenceNumber"] != KNOWN_CRN:
                return httpx2.Response(500, text=UNKNOWN_CRN_ERROR_PAGE)
            return httpx2.Response(200, json=section_answer())
        if path.endswith("/classSearch/getTerms"):
            return httpx2.Response(
                200, json=[{"code": "202703", "description": "2027 Spring"}]
            )
        if path.endswith("/classSearch/get_subject"):
            return httpx2.Response(
                200,
                json=[
                    {"code": "ACCT", "description": "Accounting"},
                    {
                        "code": "CIS",
                        "description": "Computer &amp; Information Science",
                    },
                    {"code": "MIS", "description": "Management Information Systems"},
                ],
            )
        if path.endswith("/classSearch/get_campus"):
            return httpx2.Response(200, json=[{"code": "MN", "description": "Main"}])
        if path.endswith("/classSearch/get_partOfTerm"):
            return httpx2.Response(
                200,
                json=[
                    {
                        "code": "07A",
                        "description": "7-week Courses (7A) 01/11/2027 - 03/08/2027",
                    }
                ],
            )
        if path.endswith("/classSearch/get_instructor"):
            # Banner numbers instructors per session, so codes differ between searches.
            return httpx2.Response(
                200,
                json=[
                    {"code": f"{self.sessions}01", "description": "Nahed Hamid"},
                    {"code": f"{self.sessions}02", "description": "Hamid Heravi"},
                    {
                        "code": f"{self.sessions}03",
                        "description": "Idrisa B. Abdul-Hamid",
                    },
                ],
            )
        return httpx2.Response(404)

    def service(
        self, cache: MemoryCache | None = None, sleep: Sleep = no_wait
    ) -> ClassSearchService:
        transport = httpx2.MockTransport(self.handler)
        return ClassSearchService(
            BannerClassSearchClient(BASE_URL, transport=transport),
            BannerSectionClient(BASE_URL, transport=transport),
            cache,
            sleep,
        )

    def paths(self) -> list[str]:
        return [
            r.url.path.removeprefix("/StudentRegistrationSsb/ssb")
            for r in self.requests
        ]


FILTERS = SearchFilters(term="202703", subject="CIS", course_number="2168")


async def kept_search(age: timedelta) -> MemoryCache:
    """A cache holding Banner's answer to `FILTERS` from `age` ago."""
    cache = MemoryCache()
    await FakeBanner().service(cache).search(FILTERS)
    [(key, value)] = cache.values.items()
    answer = ClassSearchResult.model_validate_json(value)
    older = answer.model_copy(update={"fetched_at": answer.fetched_at - age})
    cache.values[key] = older.model_dump_json(by_alias=True)
    return cache


def kept_answer(cache: MemoryCache) -> ClassSearchResult:
    [value] = cache.values.values()
    return ClassSearchResult.model_validate_json(value)


# Banner needs no header, so only httpx2's own (and the cookie and form ones) go out.
HTTPX_DEFAULT_HEADERS = {
    "host",
    "accept",
    "accept-encoding",
    "connection",
    "user-agent",
    "cookie",
    "content-length",
    "content-type",
}


class TestSearch:
    async def test_selects_the_term_then_searches(self):
        banner = FakeBanner()
        await banner.service().search(FILTERS)
        assert banner.paths() == ["/term/search", "/searchResults/searchResults"]
        term_post, search = banner.requests
        assert term_post.method == "POST"
        assert term_post.content == b"term=202703"
        assert search.url.params["txt_subject"] == "CIS"
        assert search.url.params["txt_courseNumber"] == "2168"
        assert search.url.params["txt_term"] == "202703"

    async def test_sends_only_what_banner_needs(self):
        """The smallest requests reverse-engineering/guest-requests found."""
        banner = FakeBanner()
        await banner.service().search(FILTERS)
        term_post, search = banner.requests
        assert not term_post.url.params
        assert dict(search.url.params) == {
            "txt_term": "202703",
            "txt_subject": "CIS",
            "txt_courseNumber": "2168",
            "pageMaxSize": "50",
        }
        for request in banner.requests:
            assert set(request.headers) <= HTTPX_DEFAULT_HEADERS

    async def test_sends_the_offset_past_the_first_page(self):
        banner = FakeBanner()
        await banner.service().search(
            SearchFilters(term="202703", subject="CIS", offset=50)
        )
        assert banner.requests[1].url.params["pageOffset"] == "50"

    async def test_each_search_uses_a_fresh_session(self):
        """Banner keeps the last search in the session, so cookies must not carry over."""
        banner = FakeBanner()
        service = banner.service()
        await service.search(FILTERS)
        await service.search(SearchFilters(term="202703", keyword="algebra"))
        first_term, first_search, second_term, second_search = banner.requests
        assert "cookie" not in first_term.headers
        assert first_search.headers["cookie"] == "JSESSIONID=s1"
        assert "cookie" not in second_term.headers
        assert second_search.headers["cookie"] == "JSESSIONID=s2"

    async def test_returns_sections_with_text_unescaped(self):
        result = await FakeBanner().service().search(FILTERS)
        assert result.total_count == 2
        first = result.sections[0]
        assert first.subject_description == "Computer & Information Science"
        assert (
            first.meetings_faculty[0].meeting_time.building_description
            == "Science Education & Research"
        )
        assert result.sections[1].meetings_faculty[0].meeting_time.begin_time is None

    async def test_counts_only_seats_the_cross_list_group_has_room_for(self):
        body = json.loads((FIXTURES_DIR / "class_search.json").read_text())
        body["data"][0] |= {"crossList": "2F", "crossListAvailable": 0}
        result = await FakeBanner(search_body=body).service().search(FILTERS)
        assert [s.seats_available for s in result.sections] == [0, 0]

    async def test_counts_the_open_seats_held_for_certain_students(self):
        """ACCT 3512 in Spring 2027: 17 open, 6 of them reserved."""
        body = json.loads((FIXTURES_DIR / "class_search.json").read_text())
        body["data"][0] |= {
            "seatsAvailable": 17,
            "reservedSeatSummary": {
                "seatsAvailableReserved": 6,
                "seatsAvailableUnreserved": 11,
            },
        }
        body["data"][1] |= {"seatsAvailable": 2, "reservedSeatSummary": None}
        result = await FakeBanner(search_body=body).service().search(FILTERS)
        assert [
            (s.seats_available, s.reserved_seats_available) for s in result.sections
        ] == [(17, 6), (2, 0)]

    async def test_serves_repeat_searches_from_cache(self):
        banner = FakeBanner()
        cache = MemoryCache()
        service = banner.service(cache)
        first = await service.search(FILTERS)
        again = await service.search(FILTERS)
        assert len(banner.requests) == 2
        assert again == first
        assert list(cache.ttls.values()) == [SEARCH_KEPT_SECONDS]

    async def test_empty_results_are_not_cached(self):
        """Banner sometimes answers with nothing for a moment; that mustn't stick."""
        banner = FakeBanner(search_body={"success": True, "totalCount": 0, "data": []})
        cache = MemoryCache()
        service = banner.service(cache)
        await service.search(FILTERS)
        await service.search(FILTERS)
        assert banner.paths().count("/searchResults/searchResults") == 2
        assert cache.values == {}

    async def test_an_unknown_instructor_is_looked_up_again(self):
        banner = FakeBanner()
        service = banner.service(MemoryCache())
        nobody = SearchFilters(term="202703", instructor="Nobody")
        await service.search(nobody)
        await service.search(nobody)
        assert banner.paths().count("/classSearch/get_instructor") == 2

    async def test_a_broken_cache_doesnt_break_search(self):
        class DownCache:
            async def get(self, name: str) -> str | None:
                raise ConnectionError("redis is down")

            async def set(
                self, name: str, value: str, ex: int, nx: bool = False
            ) -> None:
                raise ConnectionError("redis is down")

            async def delete(self, *names: str) -> None:
                raise ConnectionError("redis is down")

        result = await FakeBanner().service(DownCache()).search(FILTERS)
        assert result.total_count == 2

    async def test_a_minute_old_answer_is_asked_for_again(self):
        cache = await kept_search(SEARCH_FRESH_FOR)
        old = kept_answer(cache)
        banner = FakeBanner()
        result = await banner.service(cache).search(FILTERS)
        assert banner.paths().count("/searchResults/searchResults") == 1
        assert not result.stale
        assert result.fetched_at > old.fetched_at
        assert kept_answer(cache) == result

    async def test_shows_the_last_answer_while_banner_is_down(self):
        cache = await kept_search(timedelta(minutes=5))
        result = await FakeBanner(status=503).service(cache).search(FILTERS)
        assert result.stale
        assert result.fetched_at == kept_answer(cache).fetched_at
        assert result.total_count == 2

    async def test_another_request_asking_banner_leaves_the_last_answer(self):
        """A crowd searching the same course sends Banner one search."""
        cache = LockedCache()
        cache.values = (await kept_search(SEARCH_FRESH_FOR)).values
        banner = FakeBanner()
        result = await banner.service(cache).search(FILTERS)
        assert banner.requests == []
        assert result == kept_answer(cache)
        assert not result.stale

    async def test_waits_for_another_request_to_answer_first(self):
        answered = await kept_search(timedelta())
        cache = LockedCache()

        async def answer_meanwhile(seconds: float) -> None:
            cache.values = answered.values

        banner = FakeBanner()
        result = await banner.service(cache, answer_meanwhile).search(FILTERS)
        assert banner.requests == []
        assert result == kept_answer(answered)

    async def test_asks_banner_itself_when_the_other_request_never_answers(self):
        waits: list[float] = []

        async def wait(seconds: float) -> None:
            waits.append(seconds)

        banner = FakeBanner()
        result = await banner.service(LockedCache(), wait).search(FILTERS)
        assert sum(waits) == SEARCH_WAIT_SECONDS
        assert set(waits) == {SEARCH_POLL_SECONDS}
        assert result.total_count == 2

    async def test_different_filters_are_cached_separately(self):
        banner = FakeBanner()
        service = banner.service(MemoryCache())
        await service.search(FILTERS)
        await service.search(SearchFilters(term="202703", subject="MATH"))
        assert banner.paths().count("/searchResults/searchResults") == 2

    @pytest.mark.parametrize(
        "banner",
        [
            FakeBanner(status=503),
            FakeBanner(search_body={"success": False}),
            FakeBanner(search_body=["not", "a", "search"]),
        ],
    )
    async def test_unusable_responses_raise_unavailable(self, banner: FakeBanner):
        with pytest.raises(ClassSearchUnavailable):
            await banner.service().search(FILTERS)

    async def test_transport_errors_raise_unavailable(self):
        def fail(request: httpx2.Request) -> httpx2.Response:
            raise httpx2.ConnectTimeout("timed out", request=request)

        transport = httpx2.MockTransport(fail)
        service = ClassSearchService(
            BannerClassSearchClient(BASE_URL, transport=transport),
            BannerSectionClient(BASE_URL, transport=transport),
            None,
        )
        with pytest.raises(ClassSearchUnavailable):
            await service.search(FILTERS)


class TestSearchFilters:
    async def test_code_lists_are_sent_comma_separated(self):
        banner = FakeBanner()
        await banner.service().search(
            SearchFilters(
                term="202703",
                attributes=("GA", "GW"),
                campuses=("MN", "CC"),
                instructional_methods=("OLL", "VIRT"),
                parts_of_term=("07A",),
            )
        )
        sent = banner.requests[-1].url.params
        assert sent["txt_attribute"] == "GA,GW"
        assert sent["txt_campus"] == "MN,CC"
        assert sent["txt_instructionalMethod"] == "OLL,VIRT"
        assert sent["txt_partOfTerm"] == "07A"

    @pytest.mark.parametrize(
        ("number_from", "number_to", "sent_from", "sent_to"),
        [
            ("3000", "4999", "3000", "4999"),
            # Banner compares as text: "999" would sort after "9063".
            ("0", "999", "0000", "0999"),
            ("5000", "", "5000", "9999"),
            ("", "1999", "0000", "1999"),
        ],
    )
    async def test_course_number_ranges_have_both_ends_in_four_digits(
        self, number_from, number_to, sent_from, sent_to
    ):
        banner = FakeBanner()
        await banner.service().search(
            SearchFilters(
                term="202703",
                subject="MATH",
                course_number_from=number_from,
                course_number_to=number_to,
            )
        )
        sent = banner.requests[-1].url.params
        assert sent["txt_course_number_range"] == sent_from
        assert sent["txt_course_number_range_to"] == sent_to

    async def test_no_range_sends_no_range(self):
        banner = FakeBanner()
        await banner.service().search(FILTERS)
        assert "txt_course_number_range" not in banner.requests[-1].url.params

    async def test_instructor_is_looked_up_in_the_search_session(self):
        banner = FakeBanner()
        await banner.service().search(
            SearchFilters(term="202703", instructor="nahed hamid")
        )
        assert banner.paths() == [
            "/term/search",
            "/classSearch/get_instructor",
            "/searchResults/searchResults",
        ]
        _, lookup, search = banner.requests
        assert lookup.url.params["searchTerm"] == "nahed"
        assert lookup.headers["cookie"] == search.headers["cookie"] == "JSESSIONID=s1"
        assert search.url.params["txt_instructor"] == "101"

    async def test_one_name_matches_every_instructor_with_it(self):
        banner = FakeBanner()
        await banner.service().search(SearchFilters(term="202703", instructor="Hamid"))
        assert banner.requests[-1].url.params["txt_instructor"] == "101,102,103"

    @pytest.mark.parametrize(
        ("typed", "looked_up", "codes"),
        [
            ("Nahed", "nahed", "101"),
            ("Hamid, Nahed", "hamid", "101"),
            ("N. Hamid", "hamid", "101"),
            # Banner's lookup finds nothing for "abdul-hamid" itself.
            ("Abdul-Hamid", "abdul", "103"),
        ],
    )
    async def test_names_are_matched_word_by_word(self, typed, looked_up, codes):
        banner = FakeBanner()
        await banner.service().search(SearchFilters(term="202703", instructor=typed))
        lookup = banner.requests[1]
        assert lookup.url.params["searchTerm"] == looked_up
        assert banner.requests[-1].url.params["txt_instructor"] == codes

    async def test_a_name_without_letters_finds_nothing(self):
        banner = FakeBanner()
        result = await banner.service().search(
            SearchFilters(term="202703", instructor="--")
        )
        assert result.total_count == 0
        assert banner.paths() == ["/term/search"]

    async def test_an_unknown_instructor_finds_nothing_without_searching(self):
        """An empty instructor filter would match every section in the term."""
        banner = FakeBanner()
        result = await banner.service().search(
            SearchFilters(term="202703", instructor="Nobody Here")
        )
        assert result.total_count == 0
        assert result.sections == []
        assert "/searchResults/searchResults" not in banner.paths()


class TestLookups:
    async def test_terms_are_cached_for_an_hour(self):
        banner = FakeBanner()
        cache = MemoryCache()
        service = banner.service(cache)
        terms = await service.terms()
        await service.terms()
        assert [t.code for t in terms] == ["202703"]
        assert len(banner.requests) == 1
        assert dict(banner.requests[0].url.params) == {"offset": "1", "max": "10"}
        assert cache.ttls == {"classes:terms": TERMS_TTL_SECONDS}

    async def test_subjects_are_unescaped(self):
        subjects = await FakeBanner().service().subjects("202703")
        assert subjects[1].description == "Computer & Information Science"

    async def test_subjects_match_the_code_or_name_in_any_case(self):
        service = FakeBanner().service()
        assert [s.code for s in await service.subjects("202703", " cis ")] == ["CIS"]
        assert [s.code for s in await service.subjects("202703", "INFO")] == [
            "CIS",
            "MIS",
        ]
        assert [s.code for s in await service.subjects("202703", "&")] == ["CIS"]

    async def test_one_cached_subject_list_serves_every_query(self):
        banner = FakeBanner()
        cache = MemoryCache()
        service = banner.service(cache)
        for query in ("", "cis", "acc"):
            await service.subjects("202703", query)
        [request] = banner.requests
        assert dict(request.url.params) == {
            "term": "202703",
            "offset": "1",
            "max": "500",
        }
        assert "classes:subjects:202703" in cache.values

    async def test_campuses_are_one_list_for_every_term(self):
        banner = FakeBanner()
        cache = MemoryCache()
        service = banner.service(cache)
        first = await service.campuses()
        await service.campuses()
        assert [item.code for item in first] == ["MN"]
        assert banner.paths() == ["/classSearch/get_campus"]
        assert not banner.requests[0].url.params
        assert list(cache.ttls.values()) == [LOOKUP_TTL_SECONDS]

    async def test_parts_of_term_are_cached_per_term(self):
        banner = FakeBanner()
        cache = MemoryCache()
        service = banner.service(cache)
        first = await service.parts_of_term("202703")
        await service.parts_of_term("202703")
        assert [item.code for item in first] == ["07A"]
        assert banner.paths() == ["/classSearch/get_partOfTerm"]
        assert dict(banner.requests[0].url.params) == {"term": "202703"}
        assert list(cache.ttls.values()) == [LOOKUP_TTL_SECONDS]


class TestSection:
    async def test_names_the_course_with_its_subject_code(self):
        summary = await FakeBanner().service().section("202703", KNOWN_CRN)
        assert summary.model_dump(by_alias=False) == {
            "crn": KNOWN_CRN,
            "title": "Software Security",
            "subject": "CIS",
            "course_number": "3441",
            "section": "702",
        }

    async def test_unknown_crn_is_not_found(self):
        with pytest.raises(SectionNotFound):
            await FakeBanner().service().section("202703", "99999")

    async def test_banner_outage_is_unavailable(self):
        with pytest.raises(SectionUnavailable):
            await FakeBanner(status=503).service().section("202703", KNOWN_CRN)

    async def test_caches_the_answer_for_a_day(self):
        banner = FakeBanner()
        cache = MemoryCache()
        await banner.service(cache).section("202703", KNOWN_CRN)
        before = len(banner.requests)
        again = await banner.service(cache).section("202703", KNOWN_CRN)
        assert again.subject == "CIS"
        assert len(banner.requests) == before
        assert cache.ttls["classes:section:202703:50067"] == LOOKUP_TTL_SECONDS

    async def test_caches_a_missing_crn_briefly(self):
        """A typo asked about twice reaches Banner once; a new section shows within minutes."""
        banner = FakeBanner()
        cache = MemoryCache()
        with pytest.raises(SectionNotFound):
            await banner.service(cache).section("202703", "99999")
        before = len(banner.requests)
        with pytest.raises(SectionNotFound):
            await banner.service(cache).section("202703", "99999")
        assert len(banner.requests) == before
        assert cache.ttls["classes:section:202703:99999"] == MISSING_SECTION_TTL_SECONDS

    async def test_reads_a_cached_miss_stored_as_bytes(self):
        banner = FakeBanner()
        cache = BytesCache()
        with pytest.raises(SectionNotFound):
            await banner.service(cache).section("202703", "99999")
        before = len(banner.requests)
        with pytest.raises(SectionNotFound):
            await banner.service(cache).section("202703", "99999")
        assert len(banner.requests) == before

    async def test_does_not_cache_an_outage(self):
        banner = FakeBanner(status=503)
        cache = MemoryCache()
        with pytest.raises(SectionUnavailable):
            await banner.service(cache).section("202703", KNOWN_CRN)
        assert cache.values == {}
