"""Shared test fixtures.

The slowapi limiter keeps its buckets in an in-process store that would
otherwise leak between tests (a 30/min bucket filled by one test poisons
every later test hitting the same endpoint+identity). Reset the storage
around each test so every test starts with a clean limiter.
"""

import pytest

from middleware.security import limiter


@pytest.fixture(autouse=True)
def fresh_rate_limit_storage():
    limiter.reset()
    yield
    limiter.reset()
