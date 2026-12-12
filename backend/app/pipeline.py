"""
Frame pipeline: raw mat frame → oriented, zeroed grid → model → dashboard payload.

Every frame is processed (so smoothing and session timers see real time), and
the caller decides how often to forward the result to browsers.
"""

from __future__ import annotations

import logging
import math
import time
from dataclasses import dataclass

import numpy as np

from .config import DUAL_ENGINES, MODES, Settings
from .features import CELLS, COLS, ROWS
from .ml import PostureModel, Prediction

log = logging.getLogger("posture.pipeline")

# How good each posture is, 0–100. The posture score is the expectation of
# this over the model's smoothed class distribution, so it moves smoothly and
# reflects the model's uncertainty rather than snapping between labels.
QUALITY = {
    "upright": 100,
    "cross_leg_left": 60, "cross_leg_right": 60,
    "lean_left": 55, "lean_right": 55,
    "lean_forward": 50,
    "perch_edge": 45,
    "slouch_back": 25,
    # dual model (seat + backrest)
    "upright_ergonomic": 100,
    "normal_relaxed": 80,
    "lean_back_recline": 65,
    "cross_leg_left_recline": 55, "cross_leg_right_recline": 55,
    "lean_forward_no_back": 45,
    "perch_front_edge": 40,
    "slouch_lumbar_left": 25, "slouch_lumbar_right": 25,
}
# Labels that mean "nobody to score": an empty seat, or nothing touching the
# backrest (where the model can't tell empty / leaning forward / perching apart).
ABSENT = {"empty", "no_contact", "empty_seat"}
GOOD = {"upright", "upright_ergonomic"}

TARE_FRAMES = 40
TARE_SPREAD = 22.0        # 8-bit counts; a lumpier "zero" means someone was on the mat
SMOOTH_TAU_S = 0.35       # time constant of the probability EMA
HOLD_S = 0.5              # a new label must lead this long before it's committed


@dataclass
class RawFrame:
    values: np.ndarray          # 100 readings in source units, sensor order
    back: np.ndarray | None = None   # 16 backrest readings, dual-mat firmware only
    full_scale: int = 255       # 255 for 8-bit frames, 4095 for 12-bit
    seq: int | None = None
    device_fps: float | None = None
    label: str | None = None    # ground truth, from the simulator or a replay
    tared: bool = False         # already zero-referenced (replays)
    oriented: bool = False      # already in canonical orientation (simulator, replays)
    source: str = ""


class Pipeline:
    def __init__(self, settings: Settings, models: dict[str, PostureModel]):
        self.s = settings
        self.models = models
        self.mode = settings.mode if settings.mode in MODES else "seat"
        self.dual_engine = settings.dual_engine if settings.dual_engine in DUAL_ENGINES else "ml"
        self.gain = settings.gain
        self.weight_kg = settings.body_weight_kg
        # The mat moves between seat and backrest, so each keeps its own orientation.
        self.orientation = {
            "seat": {"transpose": settings.seat_transpose, "flipRows": settings.seat_flip_rows,
                     "flipCols": settings.seat_flip_cols},
            "backrest": {"transpose": settings.transpose, "flipRows": settings.flip_rows,
                         "flipCols": settings.flip_cols},
            # Dual: two physical mats on different wiring, so each gets its own
            # orientation — "dual" for the seat grid, "dual_back" for the
            # backrest grid. Set DUAL_*/DUAL_BACK_* (or flip live on the
            # dashboard) if a different board/mounting needs something else.
            "dual": {"transpose": settings.dual_transpose, "flipRows": settings.dual_flip_rows,
                     "flipCols": settings.dual_flip_cols},
            "dual_back": {"transpose": settings.dual_back_transpose, "flipRows": settings.dual_back_flip_rows,
                         "flipCols": settings.dual_back_flip_cols},
        }

        self.baseline = np.zeros(CELLS)
        self.taring = False
        self._tare_acc = np.zeros(CELLS)
        self._tare_n = 0
        self.tare_note: str | None = None
        # Dual mode: both mats can read a few counts on some cells even with
        # nobody on the chair — this varies board to board, so it isn't safe to
        # assume either one reads a clean 0 unloaded. Each one's resting value
        # per cell is recorded while the seat is empty and subtracted from every
        # frame. Kept separate from `baseline` above (seat-only mode's tare):
        # dual mode can use a different orientation, so the two aren't the same
        # array position for position.
        self.dual_seat_baseline = np.zeros(CELLS)
        self.back_baseline = np.zeros(16)
        self._back_max = np.zeros(16)
        self._back_n = 0

        self.latest: dict | None = None
        self._rate = {"n": 0, "at": time.monotonic(), "fps": 0.0}
        self._reset_tracking()
        self.reset_session()

    # ───────────────────────────── controls ─────────────────────────────

    @property
    def model(self) -> PostureModel:
        if self.mode == "dual" and self.dual_engine == "rule" and "dual_rule" in self.models:
            return self.models["dual_rule"]
        if self.mode == "dual" and self.dual_engine == "calibrated" and "dual_calib" in self.models:
            return self.models["dual_calib"]
        return self.models[self.mode]

    def set_mode(self, mode: str) -> None:
        if mode not in MODES:
            raise ValueError(f"mode must be one of {MODES}")
        if mode != self.mode:
            self.mode = mode
            self._reset_tracking()
            self.reset_session()
            log.info("Mode → %s (%s)", mode, self.model.bundle["model"])

    def set_dual_engine(self, engine: str) -> None:
        if engine not in DUAL_ENGINES:
            raise ValueError(f"engine must be one of {DUAL_ENGINES}")
        if engine == "calibrated" and "dual_calib" not in self.models:
            raise ValueError("Calibrate first: no calibration profile is active")
        if engine != self.dual_engine:
            self.dual_engine = engine
            if self.mode == "dual":
                self._reset_tracking()
                self.reset_session()
            log.info("Dual engine → %s (%s)", engine, self.model.bundle["model"])

    def refresh_model(self) -> None:
        """The active model object was swapped (e.g. another calibration profile)."""
        if self.mode == "dual":
            self._reset_tracking()

    def set_orientation(self, transpose=None, flip_rows=None, flip_cols=None) -> dict:
        o = self.orientation[self.mode]
        if transpose is not None:
            o["transpose"] = bool(transpose)
        if flip_rows is not None:
            o["flipRows"] = bool(flip_rows)
        if flip_cols is not None:
            o["flipCols"] = bool(flip_cols)
        self._reset_tracking()
        return dict(o)

    def set_calibration(self, weight_kg=None, gain=None) -> None:
        if weight_kg is not None:
            self.weight_kg = float(min(max(weight_kg, 20), 250))
        if gain is not None:
            self.gain = float(min(max(gain, 0.05), 20))

    def start_tare(self) -> None:
        self.taring = True
        self._tare_acc[:] = 0       # scratch accumulator, shared: whichever mode
        self._tare_n = 0            # is active finalises it into its own baseline
        self.tare_note = None
        if self.mode == "dual":
            self._back_max[:] = 0
            self._back_n = 0
            log.info("Zeroing seat + backrest — keep the chair empty")
        else:
            log.info("Taring — keep the mat unloaded")

    def reset_session(self) -> None:
        now = time.time()
        self.session = {"startedAt": now * 1000, "occupiedS": 0.0, "goodS": 0.0,
                        "counts": {}, "_last": time.monotonic()}

    def _reset_tracking(self) -> None:
        self._ema: dict[str, float] | None = None
        self._ema_t: float | None = None
        self.stable = None
        self._pending: str | None = None
        self._pending_since = 0.0

    # ──────────────────────────── processing ────────────────────────────

    def _to_counts(self, f: RawFrame) -> np.ndarray:
        v = np.asarray(f.values, dtype=np.float64).reshape(-1)
        if v.size != CELLS:
            raise ValueError(f"expected {CELLS} values, got {v.size}")
        # 12-bit → 8-bit, matching the ESP32's `adc >> 4`
        return v * (256.0 / (f.full_scale + 1)) if f.full_scale > 255 else v

    def _orient(self, v: np.ndarray, size: int = ROWS, key: str | None = None) -> np.ndarray:
        o = self.orientation[key or self.mode]
        g = v.reshape(size, size)
        if o["transpose"]:
            g = g.T
        if o["flipRows"]:
            g = g[::-1]
        if o["flipCols"]:
            g = g[:, ::-1]
        return np.ascontiguousarray(g).reshape(-1)

    def _accumulate_tare(self, raw: np.ndarray) -> None:
        self._tare_acc += raw
        self._tare_n += 1
        if self._tare_n < TARE_FRAMES:
            return
        avg = self._tare_acc / self._tare_n
        median = float(np.median(avg))
        spread = float(avg.max() - median)
        # Taring a loaded mat would subtract the body away forever. An unloaded
        # mat is flat, so a big peak-over-median says someone was sitting.
        if spread > TARE_SPREAD:
            self.baseline[:] = median
            self.tare_note = ("Mat looked loaded while zeroing — used a flat zero. "
                              "Step off and press Zero mat for a proper one.")
            log.warning("Tare spread %.1f — used flat median %.1f", spread, median)
        else:
            self.baseline[:] = avg
            log.info("Tare complete (median %.1f counts)", median)
        self.taring = False

    def _smooth(self, dist: dict[str, float], now: float) -> dict[str, float]:
        if self._ema is None or self._ema.keys() != dist.keys():
            self._ema = dict(dist)
        else:
            a = 1 - math.exp(-max(now - self._ema_t, 0.0) / SMOOTH_TAU_S)
            self._ema = {k: self._ema[k] + a * (dist[k] - self._ema[k]) for k in dist}
        self._ema_t = now
        return self._ema

    def _debounce(self, candidate: str, now: float) -> str:
        if self.stable is None or candidate == self.stable:
            self.stable = candidate
            self._pending = None
        elif candidate != self._pending:
            self._pending, self._pending_since = candidate, now
        elif now - self._pending_since >= HOLD_S:
            self.stable, self._pending = candidate, None
        return self.stable

    def process(self, f: RawFrame) -> dict | None:
        now = time.monotonic()
        self._tick_rate(now)
        if self.mode == "dual":
            return self._process_dual(f, now)

        counts = self._to_counts(f)
        raw = counts if f.oriented else self._orient(counts)
        if f.tared:
            self.baseline[:] = 0
            self.taring = False
        elif self.taring:
            self._accumulate_tare(raw)
            return None

        grid = np.clip(raw - self.baseline, 0, None) * self.gain
        model = self.model
        pred = model.predict(grid, self.weight_kg)

        # What the dashboard shows. Below the gate the backrest can't separate
        # empty / leaning forward / perching (all leave it unloaded), so those
        # merge into one honest "no back contact" state.
        if pred.gated:
            shown = "empty" if model.mat == "seat" else "no_contact"
            dist = {c: 0.0 for c in model.classes}
            dist[shown] = 1.0
        else:
            shown = pred.label
            dist = dict(pred.probs)
        if model.mat == "backrest":
            dist.setdefault("no_contact", 0.0)
        return self._finish(f, grid, pred, shown, dist, now)

    def _zero_dual(self, seat: np.ndarray, back: np.ndarray) -> None:
        """Record the seat's resting value per cell and the backrest's, from
        frames where nobody's on the seat yet (checked against the raw seat —
        there's no seat baseline to subtract until this finishes). The seat's
        average and the backrest's per-cell max over the window become the two
        baselines; a flat-zero fallback (same safety check as the single-mat
        tare) guards against zeroing a seat someone's actually sitting in."""
        if seat[seat >= self.model.noise_threshold].sum() >= self.model.gate:
            self.tare_note = "Someone is on the seat — get up for a second so the mat can be zeroed."
            return
        self.tare_note = None
        self._tare_acc += seat
        self._tare_n += 1
        np.maximum(self._back_max, back, out=self._back_max)
        self._back_n += 1
        if self._tare_n >= TARE_FRAMES:
            avg = self._tare_acc / self._tare_n
            median = float(np.median(avg))
            spread = float(avg.max() - median)
            if spread > TARE_SPREAD:
                self.dual_seat_baseline[:] = median
                self.tare_note = ("Seat looked loaded while zeroing — used a flat zero. "
                                  "Step off and press Zero mat for a proper one.")
                log.warning("Dual seat tare spread %.1f — used flat median %.1f", spread, median)
            else:
                self.dual_seat_baseline[:] = avg
            self.back_baseline[:] = self._back_max
            self.taring = False
            log.info("Dual zeroed — seat median %.1f counts, backrest resting total %.0f counts",
                     median, self.back_baseline.sum())

    def _process_dual(self, f: RawFrame, now: float) -> dict:
        """Seat + backrest through the dual model: raw counts and no gain; both
        mats' resting offsets are removed."""
        seat = self._to_counts(f)
        back = (np.zeros(16) if f.back is None else
                np.asarray(f.back, dtype=np.float64).reshape(-1)[:16])
        if not f.oriented:
            seat, back = self._orient(seat), self._orient(back, 4, key="dual_back")
        if f.tared:                      # replays of the training CSV are used as recorded
            self.taring = False
        else:
            if self.taring:
                self._zero_dual(seat, back)
            seat = np.clip(seat - self.dual_seat_baseline, 0, None)
            back = np.clip(back - self.back_baseline, 0, None)
        pred = self.model.predict(seat, back=back)
        if pred.gated:
            dist = {c: 0.0 for c in self.model.classes}
            dist["empty_seat"] = 1.0
            shown = "empty_seat"
        else:
            shown, dist = pred.label, dict(pred.probs)
        return self._finish(f, seat, pred, shown, dist, now, back=back)

    def _finish(self, f, grid, pred, shown, dist, now, back=None) -> dict:
        smoothed = self._smooth(dist, now)
        stable = self._debounce(max(smoothed, key=smoothed.get), now)

        present = {k: v for k, v in smoothed.items() if k not in ABSENT}
        mass = sum(present.values())
        score = (None if stable in ABSENT or mass < 1e-6 else
                 round(sum(v * QUALITY.get(k, 50) for k, v in present.items()) / mass))

        self._tick_session(now, stable)
        out = self._payload(f, grid, pred, shown, smoothed, stable, score, back)
        self.latest = out
        return out

    # ───────────────────────────── bookkeeping ───────────────────────────

    def _tick_rate(self, now: float) -> None:
        r = self._rate
        r["n"] += 1
        if now - r["at"] >= 1.0:
            r["fps"] = r["n"] / (now - r["at"])
            r["n"], r["at"] = 0, now

    def _tick_session(self, now: float, stable: str) -> None:
        s = self.session
        dt = min(now - s["_last"], 1.0)
        s["_last"] = now
        if stable not in ABSENT:
            s["occupiedS"] += dt
            if stable in GOOD:
                s["goodS"] += dt
        s["counts"][stable] = s["counts"].get(stable, 0.0) + dt

    def _payload(self, f: RawFrame, grid, pred: Prediction, shown, smoothed, stable, score, back=None) -> dict:
        model = self.model
        g = grid.reshape(ROWS, COLS)
        shown_grid = np.where(g >= model.noise_threshold, g, 0.0)
        total = float(shown_grid.sum())
        peak_i = int(shown_grid.argmax())
        occupied = not pred.gated

        feats = pred.features
        if occupied and model.mat == "dual":
            # Dual features run 0–1 (0 = left / front row); the map wants −1…+1, +y toward the front.
            cop = {"x": round(2 * feats["s_cop_x"] - 1, 3), "y": round(1 - 2 * feats["s_cop_y"], 3)}
            balance_lr = feats["s_lr_balance"] * 100
            balance_fb = feats["s_fb_balance"] * 100
        elif occupied:
            # Model features are in cell units (0–9); the map wants −1…+1 with
            # +y toward the front of the seat / top of the backrest.
            cop = {"x": round(feats["cop_x"] / 4.5 - 1, 3), "y": round(1 - feats["cop_y"] / 4.5, 3)}
            balance_lr = feats["lr_imbalance"] * 100
            balance_fb = feats["fb_imbalance" if model.mat == "seat" else "top_bottom"] * 100
        else:
            cop, balance_lr, balance_fb = {"x": 0.0, "y": 0.0}, 0.0, 0.0

        back_out = None
        if back is not None:
            bg = np.asarray(back, dtype=np.float64).reshape(4, 4)
            bg = np.where(bg >= getattr(model, "back_noise_threshold", 1.0), bg, 0.0)
            bpk = int(bg.argmax())
            back_out = {
                "rows": 4, "cols": 4,
                "grid": [round(float(v), 1) for v in bg.reshape(-1)],
                "rowProfile": [round(float(v), 1) for v in bg.sum(1)],
                "colProfile": [round(float(v), 1) for v in bg.sum(0)],
                "total": round(float(bg.sum()), 1),
                "contact": int((bg > 0).sum()),
                "touching": bool(bg.sum() >= getattr(model, "back_gate", 10.0)),
                "peak": {"value": round(float(bg.flat[bpk]), 1), "row": bpk // 4, "col": bpk % 4},
            }

        s = self.session
        return {
            "type": "frame",
            "t": time.time() * 1000,
            "seq": f.seq,
            "source": f.source,
            "deviceFps": f.device_fps,
            "inputFps": round(self._rate["fps"], 1),
            "mode": self.mode,
            "label": f.label,
            "orientation": dict(self.orientation[self.mode]),

            "rows": ROWS, "cols": COLS,
            "grid": [round(float(v), 1) for v in shown_grid.reshape(-1)],
            "rowProfile": [round(float(v), 1) for v in shown_grid.sum(1)],
            "colProfile": [round(float(v), 1) for v in shown_grid.sum(0)],
            "back": back_out,

            "sitting": occupied,
            "total": round(total, 1),
            "contact": int((shown_grid > 0).sum()),
            "peak": {"value": round(float(shown_grid.flat[peak_i]), 1),
                     "row": peak_i // COLS, "col": peak_i % COLS},
            "cop": cop,
            "balanceLR": round(balance_lr, 1),
            "balanceFB": round(balance_fb, 1),

            "posture": stable,
            "score": score,
            "model": {
                "mat": model.mat,
                "name": model.bundle["model"],
                "raw": pred.label,
                "shown": shown,
                "stable": stable,
                "confidence": round(smoothed.get(stable, 0.0), 4),
                "probs": {k: round(v, 4) for k, v in pred.probs.items()},
                "smoothed": {k: round(v, 4) for k, v in smoothed.items()},
                "scores": ({k: round(v, 3) for k, v in pred.scores.items()}
                           if pred.scores else None),
                "scoreKind": model.score_kind,
                "gated": pred.gated,
                "gate": model.gate,
                "totalLoad": round(pred.total_load, 1),
                "latencyMs": round(pred.latency_ms, 3),
                "weightKg": self.weight_kg,
                "gain": self.gain,
            },
            "features": {k: round(float(v), 4) for k, v in feats.items()},

            "session": {
                "startedAt": s["startedAt"],
                "sitSeconds": round(s["occupiedS"]),
                "goodSeconds": round(s["goodS"]),
                "byPosture": {k: round(v, 1) for k, v in s["counts"].items()},
            },
        }
