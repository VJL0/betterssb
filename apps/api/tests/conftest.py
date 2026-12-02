from __future__ import annotations

import os
from pathlib import Path

os.environ["ENVIRONMENT"] = "development"

# Point at an in-memory SQLite DB before any app imports touch the engine.
os.environ.setdefault(
    "DATABASE_URL",
    "sqlite+aiosqlite:///",
)
os.environ.setdefault("SESSION_SECRET", "test-secret-key-for-tests-at-least-32-bytes")
os.environ.setdefault("GOOGLE_CLIENT_ID", "test-client-id.apps.googleusercontent.com")
os.environ.setdefault("GOOGLE_CLIENT_SECRET", "test-client-secret")

import pytest
from httpx2 import ASGITransport, AsyncClient

from app.main import app

FIXTURES_DIR = Path(__file__).parent / "fixtures"


@pytest.fixture()
async def client():
    # HTTPS, or httpx2 won't send Secure cookies.
    async with AsyncClient(
        transport=ASGITransport(app=app), base_url="https://test"
    ) as ac:
        yield ac


@pytest.fixture()
def bulletin_html() -> str:
    return (FIXTURES_DIR / "bulletin_cs_bs.html").read_text()


@pytest.fixture()
def bulletin_cybr_html() -> str:
    return (FIXTURES_DIR / "bulletin_cybr_bs.html").read_text()


@pytest.fixture()
def dars_audit_html() -> str:
    return (FIXTURES_DIR / "dars_audit.html").read_text()
