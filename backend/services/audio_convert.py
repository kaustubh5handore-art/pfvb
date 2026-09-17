"""WhatsApp voice notes arrive as ogg/opus; Bhashini's ASR expects 16kHz mono wav.

Requires ffmpeg on the host/container (see Dockerfile).
"""

import io

from pydub import AudioSegment


class AudioConvertError(Exception):
    pass


def to_wav_16k_mono(audio_bytes: bytes, source_format: str = "ogg") -> bytes:
    try:
        audio = AudioSegment.from_file(io.BytesIO(audio_bytes), format=source_format)
    except Exception as exc:  # noqa: BLE001 — decoder errors vary by ffmpeg build
        raise AudioConvertError(f"Could not decode incoming audio ({source_format}): {exc}") from exc

    audio = audio.set_frame_rate(16000).set_channels(1).set_sample_width(2)
    out = io.BytesIO()
    audio.export(out, format="wav")
    return out.getvalue()
