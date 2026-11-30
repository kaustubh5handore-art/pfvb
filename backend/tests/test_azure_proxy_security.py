"""Tests for Azure App Service reverse proxy and cross-provider security contracts."""

import os
import pytest
from starlette.requests import Request

from middleware.security import _validated_ip, get_rate_limit_identity
from services.session_credentials import (
    generate_session_secret,
    hash_session_secret,
    verify_session_secret,
)


def _make_request(headers: dict[str, str], peer: tuple[str, int] = ("10.0.0.9", 12345)) -> Request:
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/api/health",
        "headers": [(k.lower().encode("latin1"), v.encode("latin1")) for k, v in headers.items()],
        "client": peer,
    }
    return Request(scope)


def test_validated_ip_strips_ports_correctly():
    # Azure ARR appends client IP with port
    assert _validated_ip("49.36.10.2:51234") == "49.36.10.2"
    assert _validated_ip(" 103.21.244.0:443 ") == "103.21.244.0"
    # Standard IPv4 without port
    assert _validated_ip("8.8.8.8") == "8.8.8.8"
    # IPv6 with port
    assert _validated_ip("[2001:db8::1]:8080") == "2001:db8::1"
    # Standard IPv6 without port
    assert _validated_ip("2001:db8::1") == "2001:db8::1"
    # Malformed IPs
    assert _validated_ip("not-an-ip:80") is None
    assert _validated_ip("300.300.300.300:1234") is None


def test_azure_app_service_ignores_spoofed_x_real_ip(monkeypatch):
    monkeypatch.setenv("WEBSITE_SITE_NAME", "pfvb-api")
    req = _make_request({
        "X-Real-IP": "1.1.1.1",  # Attacker spoofed
        "X-Forwarded-For": "2.2.2.2, 49.36.10.2:51234",  # ARR appended real client
    })
    # Under Azure, rightmost XFF must win over spoofed X-Real-IP
    assert get_rate_limit_identity(req) == "49.36.10.2"


def test_azure_arr_header_ignores_spoofed_x_real_ip():
    req = _make_request({
        "X-ARR-LOG-ID": "arr-guid-1234",
        "X-Real-IP": "1.1.1.1",  # Attacker spoofed
        "X-Forwarded-For": "49.36.10.2:51234",
    })
    assert get_rate_limit_identity(req) == "49.36.10.2"


def test_railway_environment_preserves_x_real_ip_priority():
    # Outside Azure, Railway edge sets X-Real-IP and overwrites client-supplied value
    req = _make_request({
        "X-Real-IP": "1.2.3.4",
        "X-Forwarded-For": "9.9.9.9, 8.8.8.8",
    })
    assert get_rate_limit_identity(req) == "1.2.3.4"


def test_cross_provider_session_credential_compatibility():
    # Verifies that session secret generation and verification is deterministic
    # and stateless across Railway and Azure instances
    secret = generate_session_secret()
    digest = hash_session_secret(secret)
    assert digest.startswith("sha256$")
    assert verify_session_secret(secret, digest) is True
    assert verify_session_secret("wrong-secret-value", digest) is False
