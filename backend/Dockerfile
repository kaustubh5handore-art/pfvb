FROM python:3.12-slim

WORKDIR /app

# ffmpeg is required by pydub to convert WhatsApp voice notes (ogg/opus) to
# the wav format Bhashini's ASR expects.
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .

EXPOSE 8000
# Railway injects its own PORT; default to 8000 for local docker runs.
#
# No --proxy-headers / --forwarded-allow-ips here, deliberately. Railway's
# router terminates TLS and is the only ingress, but it does not guarantee
# that client-supplied X-Forwarded-For values are sanitised — and uvicorn's
# "*" trust mode would rate-limit on the attacker-controlled LEFTMOST XFF
# entry (see the Phase A proxy-trust verification). Nothing in the app reads
# uvicorn's rewritten scope["client"] or scheme either, so proxy-header
# processing had no remaining legitimate consumer.
#
# Rate-limit identity is derived in application code instead
# (middleware/security.py::get_rate_limit_identity): X-Real-IP, which
# Railway's edge always sets and overwrites, then the rightmost valid
# X-Forwarded-For entry, then the socket peer. That identity is a rate-limit
# bucket key ONLY — never auth, ownership, or user identity.
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
