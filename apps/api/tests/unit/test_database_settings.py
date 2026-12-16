from __future__ import annotations

import pytest

from app.core.config import Settings

POOLED_URL = "postgresql+asyncpg://u:p@pooler.example/db"
DIRECT_URL = "postgresql+asyncpg://u:p@direct.example/db"


@pytest.fixture(autouse=True)
def isolated_env(monkeypatch: pytest.MonkeyPatch):
    # The suite's conftest sets DATABASE_URL; these tests set their own.
    monkeypatch.delenv("DATABASE_URL", raising=False)
    monkeypatch.delenv("DATABASE_URL_UNPOOLED", raising=False)


def test_migrations_use_the_unpooled_url():
    settings = Settings(
        _env_file=None, DATABASE_URL=POOLED_URL, DATABASE_URL_UNPOOLED=DIRECT_URL
    )

    assert settings.migration_database_url == DIRECT_URL


def test_migrations_fall_back_to_database_url():
    settings = Settings(_env_file=None, DATABASE_URL=POOLED_URL)

    assert settings.migration_database_url == POOLED_URL
