from __future__ import annotations

from app.modules.auth.models import User, UserSession


class TestUserTable:
    def test_email_unique(self):
        email_col = User.__table__.c.email
        assert email_col.unique is True

    def test_google_sub_unique(self):
        col = User.__table__.c.google_sub
        assert col.unique is True


class TestUserSessionTable:
    def test_token_hash_unique(self):
        col = UserSession.__table__.c.token_hash
        assert col.unique is True
