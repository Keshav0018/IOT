"""
Rule-based alternative to DualRF (dual_best_rf.joblib).

Same inputs as the trained model — dual_prep.prepare() on the seat 10x10 and
backrest 4x4 grids — but the class is picked with explicit if/elif thresholds
on a handful of engineered features (centre of pressure, left/right and
front/back balance, the "leg-cross" cue, backrest entropy/area) instead of a
random forest. No training, no weights file: every branch below is something
you could point at on the dashboard and explain.

Thresholds were chosen by grouping dual_pressure_dataset_13people.csv by its
`posture` label and comparing per-class medians of these features, then
checked against the full 20k-row dataset (~89% exact-label accuracy for the
seat-only branch, ~90% for the backrest branch — see the commit that added
this file for the analysis). It will not match the forest's ~99% test
accuracy; what it buys instead is a decision you can audit line by line.

THE ONE RULE THAT MATTERS: a label from BACK_CLASSES is only ever returned
when the backrest load actually clears back_gate. If nobody is touching the
backrest, this never reports "reclining" or "slouching" or "upright, back
supported" — because none of that is true, and saying so would mislead
whoever is reading the dashboard. See _classify().

Leg-cross detection (cross_leg_left/right and their reclined versions) is
disabled: it was too easily triggered by an ordinary upright sit on hardware
with any seat-side noise (see DISABLED_CLASSES). The branches that used to
return those four labels are removed outright, so a frame that would have
hit one of them just falls through to whatever the next rule below it says.
"""

from __future__ import annotations

import time

import numpy as np

from .ml import DISABLED_CLASSES, PostureModel, Prediction, _plain


# Seat-only postures: nothing is required of the backrest, because nothing
# is touching it when these were recorded.
NO_BACK_CLASSES = ("lean_forward_no_back", "perch_front_edge", "lean_left", "lean_right")
# Seat + backrest postures: by construction, only reachable with real
# backrest load (see _classify).
BACK_CLASSES = ("upright_ergonomic", "normal_relaxed", "lean_back_recline",
                "slouch_lumbar_left", "slouch_lumbar_right")
# DISABLED_CLASSES (imported above) lists the trained-model classes this
# engine will never return — see the module docstring.


def _classify_no_back(f: dict[str, float], seat_load: float) -> str:
    # Weight shifted hard to one side with no forward/back skew: a sideways lean.
    if f["s_lr_balance"] <= -0.25:
        return "lean_left"
    if f["s_cop_y"] > 0.41:
        return "lean_right"
    # Everything left loads the front rows (low cop_y / high fb_balance).
    # Perching concentrates almost all of it there; leaning forward spreads
    # a bit further back too.
    if f["s_fb_balance"] > 0.86 or f["s_back_lr"] <= 0.24:
        return "perch_front_edge"
    return "lean_forward_no_back"


def _classify_back(f: dict[str, float], back_load: float) -> str:
    if f["b_cop_x"] <= 0.45:                      # backrest load left of centre
        if f["b_cop_y"] <= 0.42:                    # ...and up near the shoulders
            return "lean_back_recline"
        return "slouch_lumbar_left"                 # low and left = sagging into the lumbar area
    # backrest load right of centre
    if f["b_entropy"] <= 0.39:                      # one tight contact patch, not spread out
        return "lean_back_recline" if f["s_cop_x"] <= 0.64 else "slouch_lumbar_right"
    if f["s_cop_y"] <= 0.54:                         # seat weight still forward-ish
        return "normal_relaxed" if f["b_area"] > 6.5 else "lean_back_recline"
    return "upright_ergonomic" if f["s_cop_x"] > 0.59 else "lean_back_recline"


def _classify(f: dict[str, float], seat_load: float, back_load: float, back_contact: bool) -> str:
    if not back_contact:
        return _classify_no_back(f, seat_load)
    return _classify_back(f, back_load)


class RuleBasedDual(PostureModel):
    """Drop-in alternative to DualRF for Pipeline._process_dual: same
    predict(grid, weight_kg, back) signature, same 14 classes, same gates —
    built from an existing DualRF instance so the two engines always agree
    on what counts as "occupied" and "touching the backrest"."""

    inputs_description = ("Same seat+backrest features as the dual Random Forest, "
                          "read through hand-written thresholds instead of a trained model")
    score_kind = "rule"

    def __init__(self, dual):
        self.bundle = {
            "model": "Rule-based (dual)", "model_key": "rule_dual", "mat": "dual",
            "classes": dual.classes,
        }
        self.path = dual.path
        self.mat = "dual"
        self.classes = dual.classes
        self.prep = dual.prep
        self.noise_threshold = dual.noise_threshold
        self.gate = dual.gate
        self.back_noise_threshold = dual.back_noise_threshold
        self.back_gate = dual.back_gate
        self.feature_names = dual.feature_names
        self.engineered = dual.engineered

    def meta(self) -> dict:
        return _plain({
            "mat": self.mat,
            "name": self.bundle["model"],
            "key": self.bundle["model_key"],
            "file": self.path.name,
            "classes": self.classes,
            "noiseThreshold": self.noise_threshold,
            "gate": self.gate,
            "backGate": self.back_gate,
            "engineeredFeatures": self.engineered,
            "inputs": self.inputs_description,
            "scoreKind": self.score_kind,
            "noBackClasses": list(NO_BACK_CLASSES),
            "backClasses": list(BACK_CLASSES),
            "disabledClasses": list(DISABLED_CLASSES),
        })

    def predict(self, grid: np.ndarray, weight_kg: float = 0.0, back: np.ndarray | None = None) -> Prediction:
        from . import dual_prep as D
        t0 = time.perf_counter()
        seat = np.asarray(grid, dtype=np.float32).reshape(1, 100)
        back = np.zeros((1, 16), np.float32) if back is None else np.asarray(back, np.float32).reshape(1, 16)
        tab, _, _, _ = D.prepare(seat, back, self.prep)

        feats = {k: float(v) for k, v in zip(self.feature_names[-len(self.engineered):],
                                             tab[0, -len(self.engineered):])}
        seat_load = float(D.threshold(seat, 10, self.prep["seat_thr"]).sum())
        back_load = float(D.threshold(back, 4, self.prep["back_thr"]).sum())
        back_contact = back_load >= self.back_gate
        gated = seat_load < self.gate

        # Below the gate there's nobody to read features from — don't run the
        # thresholds on sensor noise, just say so directly.
        label = "empty_seat" if gated else _classify(feats, seat_load, back_load, back_contact)
        probs = {c: (1.0 if c == label else 0.0) for c in self.classes}

        return Prediction(
            label=label, probs=probs, scores=None,
            gated=gated, features=feats,
            latency_ms=(time.perf_counter() - t0) * 1000, total_load=seat_load,
            extra={"backLoad": back_load, "backContact": back_contact})
