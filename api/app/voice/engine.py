"""Speech to text with faster-whisper ``large-v3-turbo`` on the GPU (SPEC sections 8 and 10).

GPU only, like every model of this CRM: ``device="cuda"``, ``compute_type="float16"``. When CUDA (or cuDNN) is
not available the call fails with ``voice_unavailable`` (503) instead of quietly running on the CPU. The model
is read from ``models/whisper`` (Hugging Face cache layout, ``local_files_only``: nothing is downloaded at
run time), loaded on first use and kept loaded; one transcription runs at a time.

The CUDA 12 runtime comes from the ``nvidia-cublas-cu12`` / ``nvidia-cudnn-cu12`` wheels (extra ``voice``);
their ``bin`` folders are added to the DLL search path and to ``PATH`` before CTranslate2 loads (cuDNN 9 loads
its sub-libraries with a plain PATH search).

Tests replace the engine with ``set_transcriber(fake)``: any object with ``transcribe(data, language)``
returning the dict below, plus ``status()``.
"""

from __future__ import annotations

import importlib.util
import io
import logging
import os
import re
import sys
import threading
import time
from pathlib import Path
from typing import Any, Protocol

from app.core.config import get_settings
from app.core.errors import AppError

log = logging.getLogger("app.voice")

MODEL_NAME = "large-v3-turbo"
SAMPLE_RATE = 16000
MIN_SECONDS = 0.3
DEFAULT_LANGUAGE = "ar"  # Arabic first; detection may pick English (the only other language we accept)
LANGUAGES = ("ar", "en")
UNAVAILABLE_AR = "نموذج الصوت يعمل على كرت الشاشة فقط، وكرت الشاشة غير متاح الآن لتفريغ الصوت"
NOT_INSTALLED_AR = "مكتبة تفريغ الصوت غير مثبتة؛ شغّل scripts\\update.ps1 (uv sync --extra voice)"
MODEL_MISSING_AR = "نموذج Whisper غير موجود في models\\whisper؛ شغّل scripts\\setup.ps1"


class Transcriber(Protocol):
    def transcribe(self, data: bytes, language: str | None = None) -> dict[str, Any]: ...

    def status(self) -> dict[str, Any]: ...


def unavailable(message_ar: str = UNAVAILABLE_AR, detail: Any = None) -> AppError:
    return AppError("voice_unavailable", message_ar, 503, detail)


_cuda_dirs_added = False


def add_cuda_dll_dirs() -> None:
    """Make the CUDA 12 DLLs from the nvidia-* wheels findable (Windows). PATH matters, not only
    ``os.add_dll_directory``: cuDNN 9 loads ``cudnn_engines_*.dll`` itself with a PATH search."""

    global _cuda_dirs_added
    if _cuda_dirs_added or sys.platform != "win32":
        return
    spec = importlib.util.find_spec("nvidia")
    for root in spec.submodule_search_locations if spec and spec.submodule_search_locations else []:
        for bin_dir in sorted(Path(root).glob("*/bin")):
            try:
                os.add_dll_directory(str(bin_dir))
            except OSError:
                continue
            os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")
    _cuda_dirs_added = True


def installed() -> bool:
    try:
        return importlib.util.find_spec("faster_whisper") is not None
    except (ImportError, ValueError):
        return False


def model_root() -> Path:
    env = os.environ.get("SALESAI_WHISPER_DIR")
    return Path(env) if env else Path(get_settings().root) / "models" / "whisper"


def model_present(name: str = MODEL_NAME) -> bool:
    root = model_root()
    return any(root.glob(f"models--*faster-whisper-{name}/snapshots/*/model.bin"))


def cuda_devices() -> int:
    """Number of CUDA devices CTranslate2 sees (0 when CUDA or the library is missing)."""

    try:
        add_cuda_dll_dirs()
        import ctranslate2

        return int(ctranslate2.get_cuda_device_count())
    except Exception:  # noqa: BLE001
        return 0


# What Whisper "hears" in silence or noise (measured on this GPU with large-v3-turbo: a 2 s tone or silence
# gives «اشتركوا في القناة» / "Thank you." with no_speech_prob 0.0 and a segment running to 29.98 s).
HALLUCINATIONS = {
    "اشتركوا في القناة",
    "اشترك في القناة",
    "لا تنسوا الاشتراك في القناة",
    "ترجمة نانسي قنقر",
    "شكرا للمشاهدة",
    "شكرًا للمشاهدة",
    "شكرا لكم على المشاهدة",
    "thank you.",
    "thank you",
    "thanks for watching!",
    "thanks for watching.",
    "thank you for watching.",
    "you",
}
_HAS_WORD = re.compile(r"\w")


def keep_segment(
    text: str, start: float, end: float, no_speech_prob: float, avg_logprob: float, duration: float
) -> bool:
    """False for what is not speech: punctuation only, a known silence phrase, a segment that runs past the
    end of the audio (Whisper filled the 30 s window), or one Whisper itself scores as non-speech."""

    text = (text or "").strip()
    if not _HAS_WORD.search(text):
        return False
    if text.lower().strip(" .!،") in {h.strip(" .!") for h in HALLUCINATIONS}:
        return False
    if end - duration > 1.0:
        return False
    return not (no_speech_prob > 0.6 and avg_logprob < -0.8)


class WhisperTranscriber:
    """faster-whisper on CUDA; lazy-loaded and kept loaded."""

    def __init__(self, model_name: str = MODEL_NAME, compute_type: str = "float16") -> None:
        self.model_name = model_name
        self.compute_type = compute_type
        self._model: Any = None
        self._lock = threading.Lock()
        self._run_lock = threading.Lock()
        self.load_seconds: float | None = None
        self.last_error: str | None = None

    @property
    def loaded(self) -> bool:
        return self._model is not None

    def status(self) -> dict[str, Any]:
        ok = installed()
        present = model_present(self.model_name)
        if not ok:
            state = "not_installed"
        elif not present:
            state = "model_missing"
        elif self.last_error and not self.loaded:
            state = "error"
        else:
            state = "ok"
        return {
            "status": state,
            "installed": ok,
            "model": self.model_name,
            "model_present": present,
            "loaded": self.loaded,
            "device": "cuda" if self.loaded else None,
            "compute_type": self.compute_type,
            "load_seconds": round(self.load_seconds, 2) if self.load_seconds is not None else None,
            "error": self.last_error,
        }

    def load(self) -> Any:
        with self._lock:
            if self._model is not None:
                return self._model
            if not installed():
                raise unavailable(NOT_INSTALLED_AR)
            if not model_present(self.model_name):
                raise unavailable(MODEL_MISSING_AR, {"model_root": str(model_root())})
            add_cuda_dll_dirs()
            if cuda_devices() < 1:
                self.last_error = "no CUDA device"
                raise unavailable(detail={"reason": "no_cuda_device"})
            from faster_whisper import WhisperModel

            t0 = time.perf_counter()
            try:
                model = WhisperModel(
                    self.model_name,
                    device="cuda",
                    compute_type=self.compute_type,
                    download_root=str(model_root()),
                    local_files_only=True,
                )
                # A real run: the first GPU pass builds the CUDA kernels (seconds) and a cuDNN library that
                # fails to load only shows up here, so it fails now instead of during the first request.
                import numpy as np

                list(model.transcribe(np.zeros(SAMPLE_RATE, dtype=np.float32), language="ar", beam_size=1)[0])
            except Exception as exc:  # CUDA / cuDNN problems surface here: never fall back to the CPU
                self.last_error = f"{type(exc).__name__}: {exc}"[:300]
                log.exception("whisper could not start on the GPU")
                raise unavailable(detail={"reason": self.last_error}) from exc
            self._model = model
            self.load_seconds = time.perf_counter() - t0
            self.last_error = None
            log.info("whisper %s loaded on cuda in %.1f s", self.model_name, self.load_seconds)
            return self._model

    def transcribe(self, data: bytes, language: str | None = None) -> dict[str, Any]:
        model = self.load()  # first: it reports a missing library, model or GPU as 503 voice_unavailable
        from faster_whisper import decode_audio

        try:
            samples = decode_audio(io.BytesIO(data), sampling_rate=SAMPLE_RATE)
        except Exception as exc:  # a broken upload is the request's fault, not the model's
            raise AppError(
                "invalid_audio", "تعذّر قراءة الملف الصوتي", 422, {"error": str(exc)[:300]}
            ) from exc
        duration = len(samples) / SAMPLE_RATE
        if duration < MIN_SECONDS:
            return {
                "text": "",
                "language": language or DEFAULT_LANGUAGE,
                "duration_s": round(duration, 2),
                "segments": [],
            }
        t0 = time.perf_counter()
        with self._run_lock:  # one transcription at a time keeps GPU memory flat
            lang = language if language in LANGUAGES else None
            if lang is None:
                lang = DEFAULT_LANGUAGE
                try:
                    _, _, probs = model.detect_language(samples)
                    scores = dict(probs)
                    lang = "en" if scores.get("en", 0) > scores.get("ar", 0) else "ar"
                except Exception:  # noqa: BLE001 - keep Arabic
                    lang = DEFAULT_LANGUAGE
            try:
                segments, _info = model.transcribe(
                    samples,
                    language=lang,
                    beam_size=5,
                    vad_filter=False,  # the Silero VAD runs on the CPU (ONNX): not used, GPU-only policy
                    condition_on_previous_text=False,  # stops repetition loops on long recordings
                )
                kept = [
                    {"start": round(s.start, 2), "end": round(s.end, 2), "text": s.text.strip()}
                    for s in segments
                    if keep_segment(s.text, s.start, s.end, s.no_speech_prob, s.avg_logprob, duration)
                ]
            except Exception as exc:  # noqa: BLE001
                self.last_error = f"{type(exc).__name__}: {exc}"[:300]
                log.exception("whisper transcription failed")
                raise unavailable(detail={"reason": self.last_error}) from exc
        return {
            "text": " ".join(s["text"] for s in kept).strip(),
            "language": lang,
            "duration_s": round(duration, 2),
            "segments": kept,
            "elapsed_ms": int((time.perf_counter() - t0) * 1000),
        }


_transcriber: Transcriber | None = None
_lock = threading.Lock()


def get_transcriber() -> Transcriber:
    global _transcriber
    with _lock:
        if _transcriber is None:
            _transcriber = WhisperTranscriber()
        return _transcriber


def set_transcriber(value: Transcriber | None) -> None:
    """Install a replacement (tests) or ``None`` to go back to the real engine on next use."""

    global _transcriber
    with _lock:
        _transcriber = value


def transcribe(data: bytes, language: str | None = None) -> dict[str, Any]:
    """Blocking: call it from a worker thread (``asyncio.to_thread``)."""

    result = get_transcriber().transcribe(data, language)
    result.setdefault("segments", [])
    result.setdefault("language", language or DEFAULT_LANGUAGE)
    result["text"] = (result.get("text") or "").strip()
    return result
