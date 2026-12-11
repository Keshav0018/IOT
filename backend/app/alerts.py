"""
Real-time posture alerts.

The engine watches the stream of processed frames and raises an alert when a
rule's condition has held long enough. Every rule has a cooldown so a held
posture reminds you periodically instead of on every frame. Alerts are pushed
to every open dashboard over the WebSocket, and the last ALERT_HISTORY are
kept so a dashboard that connects later still sees them.

It also samples a coarse timeline (posture + score every TIMELINE_STEP_S),
which the AI coach uses to describe how the session went.
"""

from __future__ import annotations

import time
from collections import deque
from dataclasses import dataclass, field

from .pipeline import ABSENT, GOOD, QUALITY

ALERT_HISTORY = 200
TIMELINE_STEP_S = 10.0
TIMELINE_MAX = 6 * 60 * 6          # 6 h at one point per 10 s
NEW_EPISODE_GAP_S = 90             # a fresh bad-posture episode may alert again after this

# Postures that count as "poor" for the sustained-bad-posture rule.
BAD = {k for k, q in QUALITY.items() if q <= 50}
SIDE = {"lean_left", "lean_right", "slouch_lumbar_left", "slouch_lumbar_right"}

NAMES = {
    "upright": "Upright", "lean_left": "Leaning left", "lean_right": "Leaning right",
    "lean_forward": "Leaning forward", "slouch_back": "Slouching", "perch_edge": "Perched on the edge",
    "cross_leg_left": "Legs crossed (left)", "cross_leg_right": "Legs crossed (right)",
    "no_contact": "No back contact", "empty": "Empty seat",
    "upright_ergonomic": "Upright", "normal_relaxed": "Relaxed", "lean_back_recline": "Reclining",
    "cross_leg_left_recline": "Legs crossed (left), reclined",
    "cross_leg_right_recline": "Legs crossed (right), reclined",
    "lean_forward_no_back": "Leaning forward", "perch_front_edge": "Perched on the edge",
    "slouch_lumbar_left": "Slouching to the left", "slouch_lumbar_right": "Slouching to the right",
    "empty_seat": "Empty seat",
}

TIPS = {
    "lean_forward": "Slide back until your lower back touches the backrest, screen at eye level.",
    "lean_forward_no_back": "Slide back until your lower back touches the backrest, screen at eye level.",
    "perch_edge": "Sit all the way back so your thighs and back are supported.",
    "perch_front_edge": "Sit all the way back so your thighs and back are supported.",
    "slouch_back": "Roll your hips back, sit tall and let the backrest hold your lower back.",
    "slouch_lumbar_left": "Re-centre your hips and sit tall against the backrest.",
    "slouch_lumbar_right": "Re-centre your hips and sit tall against the backrest.",
    "lean_left": "Shift your weight back onto both sit bones evenly.",
    "lean_right": "Shift your weight back onto both sit bones evenly.",
}


# Sample alerts for the "Simulate" buttons: (severity, title, body, posture).
SAMPLES = {
    "badPosture": ("critical", "Slouching for 2 min", TIPS["slouch_back"], "slouch_lumbar_left"),
    "sideLean": ("warning", "Leaning right for 3 min",
                 "Uneven load twists the pelvis and spine. Re-centre on both sit bones.", "lean_right"),
    "lowScore": ("warning", "Posture score averaging 38",
                 "Your recent posture has been mostly poor. Reset: feet flat, hips back, sit tall.", None),
    "sitBreak": ("info", "Seated for 45 min", "Time for a break: stand up, walk for 2–3 minutes and stretch.", None),
    "goodStreak": ("success", "Upright for 20 min", "Great posture streak. Keep it up!", "upright_ergonomic"),
    "sensorOffline": ("warning", "No data from the mat",
                      "The sensor stream stopped. Check the ESP32's power and Wi-Fi.", None),
}


@dataclass
class AlertConfig:
    """Thresholds, in seconds unless noted. Adjustable live from Settings."""
    badPosture: bool = True
    badPostureS: float = 60
    sideLean: bool = True
    sideLeanS: float = 120
    lowScore: bool = True
    lowScoreMin: float = 3           # minutes of sitting before it can fire
    lowScoreBelow: float = 45        # score threshold (0–100)
    sitBreak: bool = True
    sitBreakMin: float = 45          # minutes of continuous sitting
    goodStreak: bool = True
    goodStreakMin: float = 20        # minutes upright — a positive nudge
    sensorOffline: bool = True
    repeatMin: float = 5             # how often a still-true rule reminds again

    def update(self, patch: dict) -> None:
        for k, v in patch.items():
            if not hasattr(self, k):
                continue
            cur = getattr(self, k)
            if isinstance(cur, bool):
                setattr(self, k, bool(v))
            else:
                setattr(self, k, max(0.0, float(v)))

    def as_dict(self) -> dict:
        return dict(self.__dict__)


@dataclass
class _Streak:
    key: str | None = None
    since: float = 0.0


@dataclass
class AlertEngine:
    config: AlertConfig = field(default_factory=AlertConfig)
    history: deque = field(default_factory=lambda: deque(maxlen=ALERT_HISTORY))
    timeline: deque = field(default_factory=lambda: deque(maxlen=TIMELINE_MAX))
    snoozed_until: float = 0.0       # epoch seconds

    def __post_init__(self):
        self._seq = 0
        self.reset()

    # ── state ──
    def reset(self) -> None:
        self._posture = _Streak()
        self._bad = _Streak()
        self._side = _Streak()
        self._good = _Streak()
        self._sitting_since: float | None = None
        self._away_since: float | None = None
        self._score_ema: float | None = None
        self._sit_s = 0.0
        self._last_frame: float | None = None
        self._last_tick: float | None = None
        self._last_sample = 0.0
        self._fired: dict[str, float] = {}      # rule → monotonic time last fired
        self._episode: dict[str, float | None] = {}   # rule → start of the streak it fired for
        self._offline_fired = False
        self.timeline.clear()

    def snooze(self, minutes: float) -> None:
        self.snoozed_until = time.time() + max(0.0, minutes) * 60 if minutes > 0 else 0.0

    def status(self) -> dict:
        return {"config": self.config.as_dict(),
                "snoozedUntil": self.snoozed_until * 1000 if self.snoozed_until > time.time() else None,
                "progress": self.progress()}

    def progress(self) -> dict:
        """How close each rule is to firing, for the live rule monitor."""
        now = time.monotonic()
        cfg = self.config
        live = self._last_frame is not None and now - self._last_frame < 5

        def again(kind: str, episode) -> float | None:
            last = self._fired.get(kind)
            if last is None or self._episode.get(kind) != episode:
                return None
            left = cfg.repeatMin * 60 - (now - last)
            return round(left) if left > 0 else None

        def streak(kind: str, s: _Streak, need: float, on: bool) -> dict:
            active = live and s.key is not None
            return {"on": on, "active": active, "held": round(now - s.since, 1) if active else 0.0,
                    "need": need, "posture": self._posture.key if active else None,
                    "again": again(kind, s.since) if active else None}

        sitting = self._sitting_since is not None and live
        return {
            "live": live,
            "posture": self._posture.key if live else None,
            "badPosture": streak("badPosture", self._bad, cfg.badPostureS, cfg.badPosture),
            "sideLean": streak("sideLean", self._side, cfg.sideLeanS, cfg.sideLean),
            "lowScore": {"on": cfg.lowScore, "active": live and self._score_ema is not None,
                         "score": None if self._score_ema is None else round(self._score_ema),
                         "below": cfg.lowScoreBelow, "sat": round(self._sit_s), "needSat": cfg.lowScoreMin * 60,
                         "again": again("lowScore", None)},
            "sitBreak": {"on": cfg.sitBreak, "active": sitting,
                         "held": round(now - self._sitting_since) if sitting else 0, "need": cfg.sitBreakMin * 60},
            "goodStreak": streak("goodStreak", self._good, cfg.goodStreakMin * 60, cfg.goodStreak),
        }

    def counts(self) -> dict[str, int]:
        out: dict[str, int] = {}
        for a in self.history:
            out[a["kind"]] = out.get(a["kind"], 0) + 1
        return out

    # ── input ──
    def update(self, out: dict) -> list[dict]:
        """Feed one processed frame; returns the alerts it triggers."""
        now = time.monotonic()
        dt = 0.0 if self._last_frame is None else min(now - self._last_frame, 1.0)
        self._last_frame = now
        self._offline_fired = False

        posture = out.get("posture")
        score = out.get("score")
        present = posture is not None and posture not in ABSENT
        alerts: list[dict] = []
        cfg = self.config

        # Timeline for the AI coach.
        if now - self._last_sample >= TIMELINE_STEP_S:
            self._last_sample = now
            self.timeline.append({"t": round(time.time() * 1000), "posture": posture,
                                  "score": None if score is None else round(score)})

        # Sitting / break tracking: a minute away resets the sitting clock.
        if present:
            self._away_since = None
            if self._sitting_since is None:
                self._sitting_since = now
            self._sit_s += dt
        else:
            if self._away_since is None:
                self._away_since = now
            if now - self._away_since >= 60:
                self._sitting_since = None
                self._fired.pop("sitBreak", None)

        _track(self._posture, posture, now)
        _track(self._bad, "bad" if posture in BAD else None, now)
        _track(self._side, posture if posture in SIDE else None, now)
        _track(self._good, "good" if posture in GOOD else None, now)

        if score is not None and present:
            a = min(dt / 60.0, 1.0)            # ~1 min time constant
            self._score_ema = score if self._score_ema is None else self._score_ema + a * (score - self._score_ema)

        # ── rules ──
        if cfg.badPosture and self._bad.key and now - self._bad.since >= cfg.badPostureS:
            held = now - self._bad.since
            name = NAMES.get(posture, posture)
            alerts += self._fire("badPosture", "critical" if QUALITY.get(posture, 50) <= 30 else "warning",
                                 f"{name} for {_dur(held)}",
                                 TIPS.get(posture, "Sit back and tall, with your weight even on both sides."),
                                 posture, now, episode=self._bad.since)

        if cfg.sideLean and self._side.key and now - self._side.since >= cfg.sideLeanS:
            name = NAMES.get(self._side.key, self._side.key)
            alerts += self._fire("sideLean", "warning", f"{name} for {_dur(now - self._side.since)}",
                                 "Uneven load twists the pelvis and spine. Re-centre on both sit bones.",
                                 posture, now, episode=self._side.since)

        if (cfg.lowScore and self._score_ema is not None and present
                and self._sit_s >= cfg.lowScoreMin * 60 and self._score_ema < cfg.lowScoreBelow):
            alerts += self._fire("lowScore", "warning", f"Posture score averaging {round(self._score_ema)}",
                                 "Your recent posture has been mostly poor. Reset: feet flat, hips back, sit tall.",
                                 posture, now)

        if cfg.sitBreak and self._sitting_since is not None and now - self._sitting_since >= cfg.sitBreakMin * 60:
            alerts += self._fire("sitBreak", "info", f"Seated for {_dur(now - self._sitting_since)}",
                                 "Time for a break: stand up, walk for 2–3 minutes and stretch.",
                                 posture, now, repeat_s=cfg.sitBreakMin * 60)

        if cfg.goodStreak and self._good.key and now - self._good.since >= cfg.goodStreakMin * 60:
            alerts += self._fire("goodStreak", "success", f"Upright for {_dur(now - self._good.since)}",
                                 "Great posture streak. Keep it up!", posture, now,
                                 repeat_s=cfg.goodStreakMin * 60)
        return alerts

    def tick(self) -> list[dict]:
        """Called about once a second, with or without frames: notices when
        a stream that was flowing has stopped."""
        now = time.monotonic()
        self._last_tick = now
        cfg = self.config
        if (cfg.sensorOffline and self._last_frame is not None
                and not self._offline_fired and now - self._last_frame >= 15):
            self._offline_fired = True
            return self._fire("sensorOffline", "warning", "No data from the mat",
                              "The sensor stream stopped. Check the ESP32's power and Wi-Fi.",
                              None, now, repeat_s=0)
        return []

    def simulate(self, kind: str) -> dict:
        """A realistic sample of one alert type, for demos. Skips cooldowns
        and snooze, and is marked simulated in the history."""
        sample = SAMPLES.get(kind)
        if sample is None:
            raise ValueError(f"unknown alert kind {kind!r}; one of {sorted(SAMPLES)}")
        severity, title, body, posture = sample
        alert = self._make(kind, severity, title, body, posture)
        alert["simulated"] = True
        return alert

    def custom(self, title: str, body: str, severity: str = "info") -> dict:
        """A one-off alert, e.g. the test button in Settings. Never snoozed."""
        return self._make("test", severity, title, body, None)

    # ── helpers ──
    def _fire(self, kind, severity, title, body, posture, now, repeat_s: float | None = None,
              episode: float | None = None) -> list[dict]:
        """Raise `kind` unless it fired recently. While the same streak (episode)
        is held it reminds every `repeatMin`; a new episode, after the posture
        was corrected, may alert again once NEW_EPISODE_GAP_S has passed."""
        last = self._fired.get(kind)
        gap = self.config.repeatMin * 60 if repeat_s is None else repeat_s
        if last is not None:
            same = episode is None or self._episode.get(kind) == episode
            if same and gap <= 0:
                return []
            need = gap if same else min(gap, NEW_EPISODE_GAP_S)
            if now - last < need:
                return []
        self._fired[kind] = now
        self._episode[kind] = episode
        if self.snoozed_until > time.time() and severity != "success":
            return []
        return [self._make(kind, severity, title, body, posture)]

    def _make(self, kind, severity, title, body, posture) -> dict:
        self._seq += 1
        alert = {"type": "alert", "id": f"{int(time.time() * 1000)}-{self._seq}", "kind": kind,
                 "severity": severity, "title": title, "body": body, "posture": posture,
                 "at": round(time.time() * 1000)}
        self.history.append(alert)
        return alert


def _track(streak: _Streak, key: str | None, now: float) -> None:
    if key != streak.key:
        streak.key, streak.since = key, now


def _dur(s: float) -> str:
    s = int(s)
    if s < 90:
        return f"{s} s"
    m = round(s / 60)
    if m < 90:
        return f"{m} min"
    return f"{m // 60} h {m % 60:02d} min"
