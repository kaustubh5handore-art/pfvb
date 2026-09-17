"""Bhashini (dhruva-api.bhashini.gov.in) — India's government-run, free multilingual
speech API, used to transcribe WhatsApp voice notes (Web Speech API is browser-only
and can't handle audio files arriving on the server).

Register at https://bhashini.gov.in for a userID + ulcaApiKey, put them in .env as
BHASHINI_USER_ID / BHASHINI_API_KEY.

Flow (Bhashini's own two-step design):
  1. Pipeline Config Call — ask which ASR model exists for the requested language,
     get back a per-integrator inference endpoint + auth header for step 2.
  2. Pipeline Compute Call — send the actual audio (base64) to that endpoint.

Pipeline configs rarely change, so they're cached in memory per language for the
life of the process rather than re-fetched on every request.
"""

import base64
import ipaddress
import logging
import os
import socket
from urllib.parse import urlparse

import httpx

from services.audio_convert import to_wav_16k_mono

logger = logging.getLogger("pathfinder.stt_bhashini")

_CONFIG_ENDPOINT = "https://meity-auth.ulcacontrib.org/ulca/apis/v0/model/getModelsPipeline"
_DEFAULT_PIPELINE_ID = "64392f96daac500b55c543cd"

# SSRF guard: the inference callbackUrl arrives inside Bhashini's config API
# response, so never POST audio anywhere outside these government hosts, and
# never to an address that resolves into a private/internal network.
_ALLOWED_URL_SUFFIXES = (".ulcacontrib.org", ".bhashini.gov.in")


def _validate_external_url(url: str) -> None:
    parsed = urlparse(url)
    if parsed.scheme != "https" or not parsed.hostname:
        raise TranscriptionError(f"Blocked non-HTTPS endpoint URL: {url[:120]}")
    host = parsed.hostname
    if not host.endswith(_ALLOWED_URL_SUFFIXES):
        raise TranscriptionError(f"Blocked endpoint outside Bhashini/ULCA hosts: {host}")
    try:
        addr_infos = socket.getaddrinfo(host, parsed.port or 443, proto=socket.IPPROTO_TCP)
    except socket.gaierror as exc:
        raise TranscriptionError(f"Endpoint host could not be resolved: {host}") from exc
    for info in addr_infos:
        ip = ipaddress.ip_address(info[4][0])
        if (
            ip.is_private
            or ip.is_loopback
            or ip.is_link_local
            or ip.is_multicast
        ):
            raise TranscriptionError(f"Endpoint resolves to a non-public address: {host}")

_pipeline_cache: dict[str, dict] = {}


class TranscriptionError(Exception):
    pass


def is_configured() -> bool:
    return bool(os.getenv("BHASHINI_USER_ID") and os.getenv("BHASHINI_API_KEY"))


def _fetch_pipeline_config(language: str) -> dict:
    if language in _pipeline_cache:
        return _pipeline_cache[language]

    payload = {
        "pipelineTasks": [
            {"taskType": "asr", "config": {"language": {"sourceLanguage": language}}}
        ],
        "pipelineRequestConfig": {
            "pipelineId": os.getenv("BHASHINI_PIPELINE_ID", _DEFAULT_PIPELINE_ID)
        },
    }
    headers = {
        "Content-Type": "application/json",
        "userID": os.getenv("BHASHINI_USER_ID", ""),
        "ulcaApiKey": os.getenv("BHASHINI_API_KEY", ""),
    }
    _validate_external_url(_CONFIG_ENDPOINT)
    # Redirects stay off: they could bounce a validated URL onto an
    # internal target (SSRF via redirect / DNS rebinding).
    resp = httpx.post(
        _CONFIG_ENDPOINT,
        json=payload,
        headers=headers,
        timeout=15,
        follow_redirects=False,
    )
    if resp.status_code != 200:
        raise TranscriptionError(f"Bhashini config call failed ({resp.status_code}): {resp.text[:200]}")

    data = resp.json()
    try:
        asr_task = next(t for t in data["pipelineResponse"] if t["taskType"] == "asr")
        service_id = asr_task["config"][0]["serviceId"]
        endpoint_info = data["pipelineInferenceAPIEndPoint"]
        inference_url = endpoint_info["callbackUrl"]
        auth_header = endpoint_info["inferenceApiKey"]
    except (KeyError, IndexError, StopIteration) as exc:
        raise TranscriptionError(f"Unexpected Bhashini config response shape: {exc}") from exc

    _validate_external_url(inference_url)
    parsed = {
        "service_id": service_id,
        "inference_url": inference_url,
        "auth_header_name": auth_header["name"],
        "auth_header_value": auth_header["value"],
    }

    _pipeline_cache[language] = parsed
    return parsed


def transcribe(audio_bytes: bytes, language: str) -> str:
    """language: a Bhashini short code (hi, bn, ta, te, mr, gu, kn, ml, pa, or, en)."""
    if not is_configured():
        raise TranscriptionError("Bhashini credentials not configured (BHASHINI_USER_ID / BHASHINI_API_KEY).")

    wav_bytes = to_wav_16k_mono(audio_bytes, source_format="ogg")
    config = _fetch_pipeline_config(language)

    payload = {
        "pipelineTasks": [
            {
                "taskType": "asr",
                "config": {
                    "language": {"sourceLanguage": language},
                    "serviceId": config["service_id"],
                    "audioFormat": "wav",
                    "samplingRate": 16000,
                },
            }
        ],
        "inputData": {
            "audio": [{"audioContent": base64.b64encode(wav_bytes).decode("utf-8")}]
        },
    }
    headers = {
        "Content-Type": "application/json",
        config["auth_header_name"]: config["auth_header_value"],
    }
    _validate_external_url(config["inference_url"])
    resp = httpx.post(
        config["inference_url"],
        json=payload,
        headers=headers,
        timeout=30,
        follow_redirects=False,
    )
    if resp.status_code != 200:
        raise TranscriptionError(f"Bhashini ASR call failed ({resp.status_code}): {resp.text[:200]}")

    data = resp.json()
    try:
        return data["pipelineResponse"][0]["output"][0]["source"].strip()
    except (KeyError, IndexError) as exc:
        raise TranscriptionError(f"Unexpected Bhashini ASR response shape: {exc}") from exc
