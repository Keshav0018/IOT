"""
Hardware-free demo: plays a scripted sitting session so the dashboard, both
models and the real-time alerts can be exercised without an ESP32.

The script is a loop of steps (posture + how long it's held). Bad postures
are held long enough for the alert rules to fire with their default
thresholds, so a demo sees its first alert about 90 s in and another every
couple of minutes after that. Each step carries the alerts it is expected
to trigger, which the Alerts tab draws on its simulator timeline.

  seat     — parametric body shapes (sit bones + thighs) tuned so the seat CNN
             recognises each class; one shape morphs into the next.
  backrest — real training frames recovered from the SVM's support vectors,
             blended pairwise so the map moves smoothly.
  dual     — real seat + backrest frames from the 13-person training set
             (sim_dual.npz), pre-filtered to ones both dual engines agree on.

Each frame carries the posture it was generated as (`label`), shown on the
dashboard as ground truth next to what the model predicts.
"""

from __future__ import annotations

import math
import threading
import time
from pathlib import Path
from typing import Callable

import numpy as np

from ..pipeline import RawFrame
from .base import Emit, Source

FPS = 25
MORPH_S = 1.2         # blend time between postures
REST = 1.5            # resting offset of an unloaded mat, removed by the tare
DUAL_PLAY_FPS = 6     # the dataset was recorded at ~6 frames/s
DUAL_PACK = Path(__file__).with_name("sim_dual.npz")

# hip_row, thigh_row, dx, hipL, hipR, thighL, thighR, hip_sigma, thigh_sigma,
# thighL_dx, thighR_dx, amplitude — found by searching shapes against the CNN.
SEAT_SHAPES = {
    "upright":         [5.57, 2.20, 0.41, 1.12, 1.09, 0.95, 0.65, 1.59, 2.07, -2.30, 2.48, 29.7],
    "lean_left":       [7.79, 4.48, -0.97, 0.38, 0.08, 1.45, 0.02, 1.40, 1.11, -2.20, 2.41, 30.9],
    "lean_right":      [6.28, 2.33, 1.58, 0.24, 1.42, 0.08, 1.44, 1.32, 2.00, -1.15, 2.39, 23.9],
    "lean_forward":    [6.52, 1.96, 1.73, 1.37, 1.49, 0.91, 0.99, 1.07, 1.88, -2.08, -0.28, 20.9],
    "slouch_back":     [8.77, 5.08, 0.94, 1.19, 0.63, 0.00, 0.07, 1.32, 1.54, -1.56, 2.27, 20.2],
    "perch_edge":      [4.76, 2.18, 0.60, 0.24, 0.05, 0.92, 1.44, 1.59, 1.02, 2.30, -2.23, 25.7],
    "cross_leg_left":  [8.59, 3.48, -1.51, 1.51, 0.54, 0.56, 0.91, 1.67, 2.20, 0.78, 1.57, 26.9],
    "cross_leg_right": [5.59, 1.31, 0.35, 0.32, 1.10, 1.17, 0.06, 1.49, 1.45, -2.38, 0.66, 29.1],
}

# (posture, seconds held, what's happening, [(seconds into the step, alert expected)]).
# Expected alerts assume the default thresholds: bad posture 60 s, side lean 120 s.
SCRIPTS = {
    "dual": [
        ("empty_seat", 5, "Nobody seated yet: the mat zeroes itself", []),
        ("upright_ergonomic", 25, "Sits down upright: good posture, nothing to flag", []),
        ("slouch_lumbar_left", 125, "Slouches to the left and stays there", [(60, "badPosture"), (120, "sideLean")]),
        ("upright_ergonomic", 30, "Sits up straight: every timer resets", []),
        ("normal_relaxed", 20, "Relaxed but supported: still fine", []),
        ("perch_front_edge", 35, "Perches on the front edge: a poor posture, the timer starts", []),
        ("lean_forward_no_back", 40, "Leans forward off the backrest: still poor, the timer keeps running",
         [(25, "badPosture")]),
        ("upright_ergonomic", 25, "Back to upright", []),
        ("lean_back_recline", 30, "Reclines against the backrest: acceptable", []),
        ("slouch_lumbar_right", 70, "Slouches to the right: the average score sinks too",
         [(43, "lowScore"), (60, "badPosture")]),
        ("upright_ergonomic", 30, "Upright again", []),
        ("empty_seat", 15, "Stands up for a moment", []),
    ],
    "seat": [
        ("empty", 5, "Nobody seated yet: the mat zeroes itself", []),
        ("upright", 25, "Sits down upright: good posture, nothing to flag", []),
        ("slouch_back", 70, "Slouches back and stays there", [(60, "badPosture")]),
        ("upright", 25, "Sits up straight: every timer resets", []),
        ("perch_edge", 35, "Perches on the front edge: a poor posture, the timer starts", []),
        ("lean_forward", 40, "Leans forward: still poor, the timer keeps running", [(25, "badPosture")]),
        ("upright", 25, "Back to upright", []),
        ("lean_right", 125, "Leans to the right for a long time", [(120, "sideLean")]),
        ("upright", 25, "Upright again", []),
        ("cross_leg_left", 20, "Crosses the left leg: fair", []),
        ("slouch_back", 70, "Slouches again: the average score sinks too", [(39, "lowScore"), (60, "badPosture")]),
        ("empty", 15, "Stands up for a moment", []),
    ],
    "backrest": [
        ("empty", 5, "Nobody against the backrest: the mat zeroes itself", []),
        ("upright", 25, "Sits back upright: good posture", []),
        ("slouch_back", 70, "Slouches and stays there", [(60, "badPosture")]),
        ("upright", 25, "Sits up straight: every timer resets", []),
        ("lean_left", 125, "Leans to the left for a long time", [(120, "sideLean")]),
        ("upright", 25, "Back to upright", []),
        ("slouch_back", 70, "Slouches again", [(60, "badPosture")]),
        ("upright", 20, "Upright again", []),
        ("empty", 15, "Leans away from the backrest for a moment", []),
    ],
}


def script_for(mode: str) -> list[dict]:
    """The script as the dashboard sees it."""
    out, at = [], 0.0
    for label, secs, caption, expect in SCRIPTS.get(mode, SCRIPTS["seat"]):
        out.append({"label": label, "seconds": secs, "start": at, "caption": caption,
                    "expect": [{"at": off, "kind": k} for off, k in expect]})
        at += secs
    return out


_R = np.arange(10)[:, None]
_C = np.arange(10)[None, :]


def _blob(cx, cy, amp, s):
    return amp * np.exp(-((_C - cx) ** 2 + (_R - cy) ** 2) / (2 * s * s))


def seat_shape(p) -> np.ndarray:
    hr, tr, dx, la, ra, lt, rt, sh, st, tlx, trx, amp = p
    g = (_blob(3 + dx, hr, la, sh) + _blob(6 + dx, hr, ra, sh)
         + _blob(3 + dx * 0.5 + tlx, tr, lt, st) + _blob(6 + dx * 0.5 + trx, tr, rt, st))
    return g * amp


def _ease(x: float) -> float:
    x = min(max(x, 0.0), 1.0)
    return x * x * (3 - 2 * x)


def _load_dual_pack() -> dict[str, tuple[np.ndarray, np.ndarray]]:
    try:
        z = np.load(DUAL_PACK)
    except OSError:
        return {}
    return {k[2:]: (z[k].astype(float), z["b_" + k[2:]].astype(float)) for k in z.files if k.startswith("s_")}


class SimSource(Source):
    kind = "sim"
    link_label = "Simulator"

    def __init__(self, emit: Emit, get_mode: Callable[[], str],
                 backrest_prototypes: dict[str, list[np.ndarray]]):
        super().__init__(emit)
        self.get_mode = get_mode
        self.protos = backrest_prototypes
        self.dual = _load_dual_pack()
        self.rng = np.random.default_rng()
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._run, name="sim", daemon=True)
        self._state = {"mode": None, "step": 0, "elapsed": 0.0, "loopStart": time.time()}

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._thread.join(timeout=2)

    def info(self) -> dict:
        """Where the script is, for the dashboard's simulator timeline."""
        st = dict(self._state)
        mode = st["mode"] or self.get_mode()
        steps = script_for(mode)
        return {"mode": mode, "step": st["step"], "elapsed": round(st["elapsed"], 1),
                "loopS": sum(s["seconds"] for s in steps), "steps": steps}

    # ── one posture "scene": a function of time since the step began → (seat, back) ──
    def _scene(self, mode: str, label: str) -> Callable[[float, float], tuple[np.ndarray, np.ndarray | None]]:
        if mode == "dual" and label in self.dual:
            seats, backs = self.dual[label]
            n, off = len(seats), int(self.rng.integers(len(seats)))

            def play(t: float, _len: float):
                x = off + t * DUAL_PLAY_FPS
                i, f = int(x) % n, x - int(x)
                j = (i + 1) % n
                return seats[i] * (1 - f) + seats[j] * f, backs[i] * (1 - f) + backs[j] * f
            return play

        if label in ("empty", "empty_seat") or (mode == "backrest" and label not in self.protos) \
                or (mode != "backrest" and label not in SEAT_SHAPES):
            z = np.zeros((10, 10))
            back = np.zeros(16) if mode == "dual" else None
            return lambda t, _len: (z, back)

        if mode == "backrest":
            pool = self.protos[label]
            a, b = self.rng.choice(len(pool), 2)
            start, end = pool[a].astype(float), pool[b].astype(float)
        else:
            base = np.asarray(SEAT_SHAPES[label], dtype=float)
            jitter = np.zeros_like(base)
            jitter[[0, 1, 2]] = self.rng.normal(0, 0.12, 3)
            start, end = seat_shape(base), seat_shape(base + jitter)

        def drift(t: float, length: float):
            # Wander between two variants of the shape so the map keeps moving.
            d = 0.5 - 0.5 * math.cos(2 * math.pi * t / min(length, 12.0))
            return start + (end - start) * d, None
        return drift

    def _run(self) -> None:
        seq = 0
        mode = None
        last = blend_from = None                     # last frame sent; frame to blend out of
        while not self._stop.is_set():
            now = time.monotonic()
            if self.get_mode() != mode:              # mode switched: restart the script
                mode = self.get_mode()
                script = SCRIPTS.get(mode, SCRIPTS["seat"])
                idx, seg_start = 0, now
                cur = self._scene(mode, script[0][0])
                last = blend_from = None
                self._state = {"mode": mode, "step": 0, "elapsed": 0.0, "loopStart": time.time()}
            elif now - seg_start >= script[idx][1]:
                idx = (idx + 1) % len(script)
                seg_start = now
                cur = self._scene(mode, script[idx][0])
                blend_from = last
                if idx == 0:
                    self._state["loopStart"] = time.time()

            t = now - seg_start
            label, length = script[idx][0], script[idx][1]
            self._state.update(step=idx, elapsed=t)

            seat, back = cur(t, length)
            morph = _ease(t / MORPH_S)
            if blend_from is not None and morph < 1:   # ease out of the previous posture
                pseat, pback = blend_from
                seat = pseat + (seat - pseat) * morph
                if back is not None and pback is not None:
                    back = pback + (back - pback) * morph
            shown_label = label if morph > 0.5 or blend_from is None else script[(idx - 1) % len(script)][0]
            last = (seat, back)

            seq += 1
            if mode == "dual":
                values = np.clip(np.round(seat), 0, 255).reshape(-1)
                bvals = np.clip(np.round(back if back is not None else np.zeros(16)), 0, 255).reshape(-1)
                self.emit(RawFrame(values, back=bvals, seq=seq, device_fps=FPS, label=shown_label,
                                   tared=True, oriented=True))
            else:
                noisy = seat + REST + self.rng.normal(0, 0.45, seat.shape)
                values = np.clip(np.round(noisy), 0, 255).reshape(-1)
                self.emit(RawFrame(values, seq=seq, device_fps=FPS, label=shown_label, oriented=True))
            self._stop.wait(1 / FPS)
