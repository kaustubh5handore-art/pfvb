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
# --proxy-headers: Railway terminates TLS at its shared router, so the socket
# peer the app sees is the proxy, not the client. Without this, slowapi's
# per-IP rate limiting would see ONE shared proxy IP for ALL users (a single
# global bucket — legit-user lockout and broken abuse limits).
#
# --forwarded-allow-ips="*": trust the X-Forwarded-For header from the peer.
# Safe in this container because Railway's router is the ONLY ingress — the
# container port is not publicly reachable except through the proxy, which
# overwrites/extends client-supplied XFF values with the real client IP.
# Do NOT reuse this flag on an ingress that accepts direct public traffic.
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000} --proxy-headers --forwarded-allow-ips=*"]
