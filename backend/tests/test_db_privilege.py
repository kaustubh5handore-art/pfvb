"""Tests for the Supabase client privilege selection (service_role preference).

These never use real credentials — the client construction is faked out and
only the KEY SELECTION logic is under test. The key VALUE must never appear
in logs or assertions.
"""

import logging

import pytest

import services.db as db


@pytest.fixture(autouse=True)
def reset_client_cache():
    db._client = None
    yield
    db._client = None


class _FakeQueryChain:
    """Generic stub: every builder method returns self; execute() returns an
    empty result. Constructed with a recorder so tests can inspect WHICH key
    value was handed to create_client (by flag, never by printing it)."""

    def __init__(self, captured):
        self._captured = captured

    def __getattr__(self, name):
        if name == "execute":
            def _execute():
                class _Result:
                    data = []
                    count = 0

                return _Result()

            return _execute
        return lambda *a, **k: self


class _FakeClient:
    def __init__(self, captured):
        self._captured = captured

    def table(self, *a, **k):
        return _FakeQueryChain(self._captured)


def _install_fakes(monkeypatch, getenv_impl):
    captured = {}

    def fake_create_client(url, key):
        captured["url"] = url
        # Store only shape/flag descriptions, never the value itself.
        captured["key_is_service"] = key == "service-role-value-under-test"
        captured["key_is_anon"] = key == "anon-value-under-test"
        return _FakeClient(captured)

    monkeypatch.setattr(db.os, "getenv", getenv_impl)
    monkeypatch.setattr("supabase.create_client", fake_create_client)
    return captured


def _base_env():
    return {
        "SUPABASE_URL": "https://test-project.supabase.co",
        "SUPABASE_SERVICE_ROLE_KEY": "service-role-value-under-test",
        "SUPABASE_ANON_KEY": "anon-value-under-test",
    }


def test_service_role_key_preferred_when_present(monkeypatch):
    captured = _install_fakes(monkeypatch, lambda name, default=None: _base_env().get(name, default))
    client = db._get_client()
    assert client is not None
    assert captured["key_is_service"] is True
    assert captured["key_is_anon"] is False


def test_falls_back_to_anon_when_no_service_role(monkeypatch):
    env = _base_env()
    env["SUPABASE_SERVICE_ROLE_KEY"] = None

    def getenv(name, default=None):
        return env.get(name, default)

    captured = _install_fakes(monkeypatch, getenv)
    client = db._get_client()
    assert client is not None
    assert captured["key_is_anon"] is True
    assert captured["key_is_service"] is False


def test_key_value_never_logged(monkeypatch, caplog):
    """The privilege LEVEL may be logged; the key VALUE must never be."""
    captured = _install_fakes(monkeypatch, lambda name, default=None: _base_env().get(name, default))
    with caplog.at_level(logging.INFO):
        db._get_client()
    joined = caplog.text
    assert "service-role-value-under-test" not in joined
    assert "anon-value-under-test" not in joined
    assert "service_role privileges" in joined


def test_unconfigured_supabase_raises_cleanly(monkeypatch):
    monkeypatch.setattr(db.os, "getenv", lambda name, default=None: None)
    with pytest.raises(RuntimeError, match="Supabase is not configured"):
        db._get_client()
