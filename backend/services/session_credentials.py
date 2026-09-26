"""Session credential crypto — PFVB Phase B.

A web session's bearer credential is a PAIR: session_id (client-generated
UUID, identifier only) + session_secret (SERVER-generated 256-bit random
token, returned to the client exactly once at session establishment).
Only a SHA-256 hex digest of the secret is persisted, so a leaked
session_id alone grants nothing: history and filing verify the secret.

This value is an authentication credential for session-scoped grievance
data ONLY. It is never used for rate-limit bucketing, analytics, or any
authorization beyond "may this caller read/write this session's
grievances".

Why plain SHA-256 and not a password KDF (PBKDF2/scrypt): the secret is
generated with `secrets.token_urlsafe(32)` — 256 bits of entropy — so the
stored digest is not brute-forceable regardless of hashing speed; a KDF
would add ~50-100ms of CPU to unauthenticated endpoints for zero security
gain (a self-inflicted DoS surface instead). If secrets ever become
human-chosen, switch to PBKDF2/scrypt and bump the stored format prefix.
"""

import hashlib
import hmac
import secrets

# Stored format: "sha256$<64 hex chars>". The prefix makes future migration
# to a KDF-based format (e.g. "pbkdf2$...") unambiguous per row.
SECRET_PREFIX = "sha256"

# Shape of a valid supplied secret: `secrets.token_urlsafe(32)` produces 43
# url-safe base64 characters. Bounds are generous so future token lengths
# still validate; the charset excludes characters that have no business in
# a token (spaces, quotes, control chars).
SECRET_PATTERN = r"^[A-Za-z0-9_-]{20,128}$"


def generate_session_secret() -> str:
    """Cryptographically secure random secret, shown to the client ONCE."""
    return secrets.token_urlsafe(32)


def hash_session_secret(secret: str) -> str:
    """One-way digest for storage. The plaintext never touches the database."""
    digest = hashlib.sha256(secret.encode("utf-8")).hexdigest()
    return f"{SECRET_PREFIX}${digest}"


def verify_session_secret(supplied: str | None, stored: str | None) -> bool:
    """Constant-time comparison of a supplied secret against the stored
    digest. Every failure mode (missing value, unknown format, mismatch)
    returns False — callers answer 401 with a generic message either way,
    so the response never reveals whether the session_id exists."""
    if not supplied or not stored:
        return False
    if not stored.startswith(f"{SECRET_PREFIX}$"):
        return False
    return hmac.compare_digest(hash_session_secret(supplied), stored)
