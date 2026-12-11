"""
AI posture coach, backed by Groq's OpenAI-compatible chat API.

Only an aggregated session summary is sent (time per posture, score trend,
alert counts) — never raw pressure frames. The API key is read from the
environment (GROQ_API_KEY, e.g. in backend/.env) and never reaches the browser.
"""

from __future__ import annotations

import json
import os
import time
import urllib.error
import urllib.request

from .alerts import NAMES
from .pipeline import ABSENT, GOOD, QUALITY

GROQ_URL = "https://api.groq.com/openai/v1/chat/completions"
DEFAULT_MODEL = "openai/gpt-oss-120b"
TIMEOUT_S = 30

SYSTEM = (
    "You are PostureGuard's ergonomics coach. You receive a summary of one sitting session "
    "measured by a pressure-sensing seat mat and backrest mat, with posture labels from an ML "
    "model. Be specific, warm and practical. Refer to the actual numbers. Do not give medical "
    "diagnoses; suggest seeing a professional only if pain is mentioned. Keep every item short "
    "(one sentence)."
)

ANALYSIS_FORMAT = (
    "Reply with a JSON object only, with these keys:\n"
    '  "headline": one-line verdict (max 12 words),\n'
    '  "rating": one of "excellent", "good", "fair", "poor",\n'
    '  "summary": 2-3 sentences on how the session went,\n'
    '  "wins": list of 1-3 things done well,\n'
    '  "improve": list of 2-4 concrete fixes, most important first,\n'
    '  "exercises": list of 2-3 objects {"name", "how", "duration"} — desk-friendly stretches '
    "targeting the problems seen,\n"
    '  "goal": one measurable goal for the next session.'
)


def configured() -> bool:
    return bool(os.environ.get("GROQ_API_KEY"))


def model_name() -> str:
    return os.environ.get("GROQ_MODEL") or DEFAULT_MODEL


def build_summary(frame: dict | None, session: dict, timeline: list[dict], alert_counts: dict,
                  mode: str) -> dict:
    """Everything the coach gets to see, already in readable units."""
    by = session.get("byPosture") or session.get("counts") or {}
    sit_s = session.get("sitSeconds", session.get("occupiedS", 0)) or 0
    good_s = session.get("goodSeconds", session.get("goodS", 0)) or 0
    seated = {k: v for k, v in by.items() if k not in ABSENT and v >= 1}
    total = sum(seated.values()) or 1

    breakdown = sorted(
        ({"posture": NAMES.get(k, k), "minutes": round(v / 60, 1), "percent": round(100 * v / total),
          "quality": QUALITY.get(k)} for k, v in seated.items()),
        key=lambda r: -r["minutes"])

    scores = [p["score"] for p in timeline if p.get("score") is not None]
    trend = None
    if len(scores) >= 6:
        half = len(scores) // 2
        first, last = sum(scores[:half]) / half, sum(scores[half:]) / (len(scores) - half)
        trend = {"firstHalfAvg": round(first), "secondHalfAvg": round(last),
                 "direction": "improving" if last > first + 5 else "worsening" if last < first - 5 else "steady"}

    # Longest unbroken stretch in a poor posture, from the 10 s timeline.
    longest, run, run_name = 0, 0, None
    longest_name = None
    for p in timeline:
        k = p.get("posture")
        if k and QUALITY.get(k, 100) <= 50:
            run = run + 1 if k == run_name else 1
            run_name = k
            if run > longest:
                longest, longest_name = run, k
        else:
            run, run_name = 0, None

    current = frame.get("posture") if frame else None
    return {
        "mat": {"dual": "seat + backrest mats", "seat": "seat mat only", "backrest": "backrest mat only"}.get(mode, mode),
        "sessionMinutes": round((time.time() * 1000 - session.get("startedAt", time.time() * 1000)) / 60000, 1),
        "seatedMinutes": round(sit_s / 60, 1),
        "uprightPercent": round(100 * good_s / sit_s) if sit_s else None,
        "currentPosture": NAMES.get(current, current) if current else None,
        "currentScore": frame.get("score") if frame else None,
        "averageScore": round(sum(scores) / len(scores)) if scores else None,
        "lowestScore": min(scores) if scores else None,
        "scoreTrend": trend,
        "postureBreakdown": breakdown,
        "longestPoorStretch": ({"posture": NAMES.get(longest_name, longest_name),
                                "minutes": round(longest * 10 / 60, 1)} if longest_name else None),
        "alertsFired": alert_counts,
        "goodPostures": sorted({NAMES.get(k, k) for k in GOOD}),
    }


class AIError(RuntimeError):
    pass


def _chat(messages: list[dict], json_mode: bool, max_tokens: int = 900) -> str:
    key = os.environ.get("GROQ_API_KEY")
    if not key:
        raise AIError("GROQ_API_KEY is not set. Add it to backend/.env and restart the backend.")
    body = {"model": model_name(), "messages": messages, "temperature": 0.4, "max_tokens": max_tokens}
    if json_mode:
        body["response_format"] = {"type": "json_object"}
    if "gpt-oss" in body["model"]:
        # A reasoning model: keep the thinking short so replies stay fast and
        # the token budget goes to the answer.
        body["reasoning_effort"] = "low"
        body["max_tokens"] = max_tokens + 1200
    req = urllib.request.Request(
        GROQ_URL, data=json.dumps(body).encode(), method="POST",
        headers={"Authorization": f"Bearer {key}", "Content-Type": "application/json",
                 "User-Agent": "PostureGuard/2.0"})
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_S) as r:
            data = json.loads(r.read())
    except urllib.error.HTTPError as e:
        detail = e.read().decode(errors="replace")[:300]
        try:
            detail = json.loads(detail)["error"]["message"]
        except Exception:
            pass
        raise AIError(f"Groq returned {e.code}: {detail}") from None
    except (urllib.error.URLError, TimeoutError) as e:
        raise AIError(f"Couldn't reach Groq: {getattr(e, 'reason', e)}") from None
    return data["choices"][0]["message"]["content"]


def analyze(summary: dict) -> dict:
    """Blocking call; run it in a thread."""
    text = _chat([
        {"role": "system", "content": SYSTEM},
        {"role": "user", "content": f"Session summary:\n{json.dumps(summary, indent=1)}\n\n{ANALYSIS_FORMAT}"},
    ], json_mode=True)
    try:
        out = json.loads(text)
    except json.JSONDecodeError:
        out = {"headline": "Session analysis", "summary": text}
    for k in ("wins", "improve", "exercises"):
        if not isinstance(out.get(k), list):
            out[k] = []
    return out


def ask(summary: dict, question: str, history: list[dict] | None = None) -> str:
    """Blocking call; a free-form question about the session."""
    msgs = [{"role": "system", "content": SYSTEM + " Answer in at most 120 words, plain text, no markdown headings."},
            {"role": "user", "content": f"Here is my current session summary:\n{json.dumps(summary)}"},
            {"role": "assistant", "content": "Got it. What would you like to know?"}]
    for h in (history or [])[-6:]:
        if h.get("role") in ("user", "assistant") and isinstance(h.get("content"), str):
            msgs.append({"role": h["role"], "content": h["content"][:1500]})
    msgs.append({"role": "user", "content": question[:1000]})
    return _chat(msgs, json_mode=False, max_tokens=400).strip()
