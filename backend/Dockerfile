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
CMD ["sh", "-c", "uvicorn main:app --host 0.0.0.0 --port ${PORT:-8000}"]
