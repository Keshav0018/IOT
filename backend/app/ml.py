"""
Model loading and inference for the seat CNN and the backrest SVM.

Both bundles are joblib dicts carrying their own metadata (classes, noise
threshold, contact gate, test metrics, hyper-parameters). We expose that
metadata as-is so the dashboard can show exactly what was trained.
"""

from __future__ import annotations

import logging
import time
import warnings
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np

from . import features as F

log = logging.getLogger("posture.ml")


@dataclass
class Prediction:
    label: str                          # model's top class
    probs: dict[str, float]             # normalised scores, sum to 1
    scores: dict[str, float] | None     # raw scores when they differ from probs
    gated: bool                         # total load below the contact gate
    features: dict[str, float]
    latency_ms: float
    total_load: float                   # after the noise threshold, before gating
    extra: dict = field(default_factory=dict)


def _plain(v):
    """numpy scalars/arrays → JSON-friendly Python values."""
    if isinstance(v, dict):
        return {k: _plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_plain(x) for x in v]
    if isinstance(v, np.generic):
        return v.item()
    if isinstance(v, np.ndarray):
        return v.tolist()
    return v


def _load_bundle(path: Path) -> dict:
    if not path.exists():
        raise FileNotFoundError(
            f"Model bundle not found: {path}\n"
            "Set MODEL_DIR to the folder holding the .joblib files.")
    # The SVM was pickled with scikit-learn 1.6.1; newer 1.x versions load it
    # unchanged but warn on every estimator. Say it once instead.
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        bundle = joblib.load(path)
    if any("InconsistentVersionWarning" in type(w.message).__name__ for w in caught):
        log.info("%s was saved with an older scikit-learn; loaded fine", path.name)
    return bundle


class PostureModel:
    mat: str

    def __init__(self, bundle: dict, path: Path):
        self.bundle = bundle
        self.path = path
        self.mat = bundle["mat"]
        self.classes = [str(c) for c in bundle["classes"]]
        self.noise_threshold = float(bundle["noise_threshold"])
        self.gate = float(bundle["contact_gate_min_load"])
        self.feature_names = [str(n) for n in bundle["feature_names"]]

    def meta(self) -> dict:
        b = self.bundle
        return _plain({
            "mat": self.mat,
            "name": b["model"],
            "key": b["model_key"],
            "file": self.path.name,
            "classes": self.classes,
            "noiseThreshold": self.noise_threshold,
            "gate": self.gate,
            "testMetrics": b.get("test_metrics", {}),
            "params": b.get("params", {}),
            "labelScheme": b.get("label_scheme"),
            "engineeredFeatures": [n for n in self.feature_names if not n.startswith("n")],
            "inputs": self.inputs_description,
            "scoreKind": self.score_kind,
        })

    inputs_description = ""
    score_kind = "probability"

    def predict(self, grid: np.ndarray, weight_kg: float) -> Prediction:
        raise NotImplementedError


# ─────────────────────────────── Seat: Tiny CNN ─────────────────────────────

class SeatCNN(PostureModel):
    inputs_description = "3×10×10 image: percent-of-load map + row/col coordinate channels"
    score_kind = "probability"

    def __init__(self, bundle: dict, path: Path):
        super().__init__(bundle, path)
        import torch
        from torch import nn

        torch.set_num_threads(1)   # one 10×10 frame: threading costs more than it saves
        self.torch = torch

        arch = bundle.get("architecture", {})
        if arch.get("n_extra", 0):
            raise ValueError("This CNN expects extra tabular inputs, which aren't supported")
        w = int(arch.get("width", 32))
        dropout = float(arch.get("dropout", 0.3))

        net = nn.Module()
        net.body = nn.Sequential(
            nn.Conv2d(3, w, 3, padding=1), nn.BatchNorm2d(w), nn.ReLU(),
            nn.Conv2d(w, 2 * w, 3, padding=1), nn.BatchNorm2d(2 * w), nn.ReLU(),
            nn.MaxPool2d(2),
            nn.Conv2d(2 * w, 4 * w, 3, padding=1), nn.BatchNorm2d(4 * w), nn.ReLU(),
            nn.AdaptiveAvgPool2d(1), nn.Flatten(),
        )
        net.head = nn.Sequential(nn.Dropout(dropout), nn.Linear(4 * w, len(self.classes)))
        net.load_state_dict(bundle["state_dict"], strict=True)
        net.eval()
        self.net = net

    def forward(self, x: np.ndarray) -> np.ndarray:
        """Batch of 3×10×10 inputs → class probabilities."""
        torch = self.torch
        with torch.inference_mode():
            logits = self.net.head(self.net.body(torch.from_numpy(np.ascontiguousarray(x))))
            return torch.softmax(logits, 1).numpy()

    def predict(self, grid: np.ndarray, weight_kg: float) -> Prediction:
        t0 = time.perf_counter()
        total = float(F.condition(grid, self.noise_threshold).sum())
        n, feats, contact = F.extract(
            grid, mat="seat", noise_threshold=self.noise_threshold,
            gate=self.gate, weight_kg=weight_kg)
        p = self.forward(F.cnn_input(n)[None])[0]
        probs = {c: float(v) for c, v in zip(self.classes, p)}
        return Prediction(
            label=self.classes[int(p.argmax())], probs=probs, scores=None,
            gated=not contact, features=feats,
            latency_ms=(time.perf_counter() - t0) * 1000, total_load=total)


# ─────────────────────────────── Backrest: SVM ─────────────────────────────

class BackrestSVM(PostureModel):
    inputs_description = "117 features: 100 percent-of-load taxels + 17 engineered, standardised"
    # SVC was trained without probability=True, so there are no calibrated
    # probabilities. decision_function (ovr) returns one-vs-one votes (0–8)
    # plus a small confidence term; we report those, and a softmax of them
    # as a relative score.
    score_kind = "votes"

    def __init__(self, bundle: dict, path: Path):
        super().__init__(bundle, path)
        self.pipe = bundle["estimator"]
        self._eng = self.feature_names[100:]

    def meta(self) -> dict:
        m = super().meta()
        # Training mean/std of each engineered feature — the dashboard uses
        # them to show the standardised value the SVM actually receives.
        sc = self.pipe.named_steps["standardscaler"]
        m["featureStats"] = {n: [float(sc.mean_[i]), float(sc.scale_[i])]
                             for i, n in enumerate(self.feature_names) if i >= 100}
        return m

    def vectorise(self, n: np.ndarray, feats: dict[str, float]) -> np.ndarray:
        return np.concatenate([n.reshape(-1), [feats[k] for k in self._eng]])[None]

    def predict(self, grid: np.ndarray, weight_kg: float) -> Prediction:
        t0 = time.perf_counter()
        total = float(F.condition(grid, self.noise_threshold).sum())
        n, feats, contact = F.extract(
            grid, mat="backrest", noise_threshold=self.noise_threshold,
            gate=self.gate, weight_kg=weight_kg)
        dec = self.pipe.decision_function(self.vectorise(n, feats))[0]
        e = np.exp(dec - dec.max())
        sm = e / e.sum()
        return Prediction(
            label=self.classes[int(dec.argmax())],
            probs={c: float(v) for c, v in zip(self.classes, sm)},
            scores={c: float(v) for c, v in zip(self.classes, dec)},
            gated=not contact, features=feats,
            latency_ms=(time.perf_counter() - t0) * 1000, total_load=total)

    def prototypes(self) -> dict[str, list[np.ndarray]]:
        """
        Training frames recovered from the support vectors, as raw 10×10 grids
        in sensor counts, keyed by class. Used by the simulator so backrest
        mode can be demoed with realistic data and no hardware.
        """
        sc = self.pipe.named_steps["standardscaler"]
        svc = self.pipe.named_steps["svc"]
        X = svc.support_vectors_ * sc.scale_ + sc.mean_
        i_total = self.feature_names.index("total_load")
        out: dict[str, list[np.ndarray]] = {}
        start = 0
        for k, count in enumerate(svc.n_support_):
            rows = X[start:start + count]
            start += count
            grids = [np.clip(np.round(r[:100] / 100 * r[i_total]), 0, 255).reshape(10, 10)
                     for r in rows if r[i_total] > 1]
            if grids:
                out[self.classes[int(svc.classes_[k])]] = grids
        return out


# ──────────────────── Dual: seat 10×10 + backrest 4×4, Random Forest ────────────────────

# Classes the trained forest knows but neither dual engine will ever report:
# on this hardware, leg-cross detection triggered too easily on an ordinary
# upright sit. DualRF below zeroes their probability mass and renormalises
# over what's left, every frame; RuleBasedDual (dual_rules.py) never has a
# branch that returns them in the first place.
DISABLED_CLASSES = ("cross_leg_left", "cross_leg_right",
                    "cross_leg_left_recline", "cross_leg_right_recline")


class DualRF(PostureModel):
    """
    One model for both mats (dual_best_rf.joblib). Its inputs come from
    dual_prep.prepare(), copied unchanged from the training notebook. It
    reads raw device counts: no tare, gain or body weight.
    """
    inputs_description = "113 features: 71 active seat cells + 16 backrest cells (each as % of its mat) + 26 engineered"
    score_kind = "probability"

    def __init__(self, bundle: dict, path: Path):
        self.bundle = bundle
        self.path = path
        self.mat = bundle["mat"]
        self.classes = [str(c) for c in bundle["classes"]]
        self.prep = bundle["prep"]
        self.noise_threshold = float(self.prep["seat_thr"])
        self.gate = float(self.prep["seat_min"])
        self.back_noise_threshold = float(self.prep["back_thr"])
        self.back_gate = float(self.prep["back_min"])
        self.feature_names = [str(n) for n in bundle["feature_names"]]
        self.engineered = [n for n in self.feature_names
                           if not (n.startswith("s_r") or n.startswith("b_r"))]
        self.estimators = [p["estimator"] for p in bundle["members"].values() if p["kind"] == "tabular"]
        if len(self.estimators) != len(bundle["members"]):
            raise ValueError("This dual bundle contains a CNN member, which isn't supported yet")
        for est in self.estimators:
            if hasattr(est, "n_jobs"):
                est.n_jobs = 1     # one frame at a time: threads cost ~20 ms per prediction
        self._disabled_idx = [i for i, c in enumerate(self.classes) if c in DISABLED_CLASSES]

    @staticmethod
    def _forest_proba(est, tab: np.ndarray) -> np.ndarray:
        """predict_proba for one frame. A random forest's probability is the mean
        of its trees' leaf class fractions; walking the trees directly gives the
        same numbers as est.predict_proba without ~15 ms of per-call overhead."""
        trees = getattr(est, "estimators_", None)
        if trees is None or getattr(est, "n_outputs_", 1) != 1:
            return est.predict_proba(tab)[0]
        x = np.ascontiguousarray(tab, dtype=np.float32)
        acc = np.zeros(len(est.classes_))
        for t in trees:
            v = t.tree_.predict(x).reshape(len(x), -1)[0]   # leaf class fractions (or counts)
            s = v.sum()
            acc += v / s if s > 0 else v
        return acc / len(trees)

    def meta(self) -> dict:
        m = super().meta()
        m["engineeredFeatures"] = self.engineered
        m["backGate"] = self.back_gate
        m["activeCells"] = [bool(a) for a in self.prep["active"]]
        m["trainedOn"] = self.bundle.get("trained_on")
        m["disabledClasses"] = list(DISABLED_CLASSES)
        return m

    def predict(self, grid: np.ndarray, weight_kg: float = 0.0, back: np.ndarray | None = None) -> Prediction:
        from . import dual_prep as D
        t0 = time.perf_counter()
        seat = np.asarray(grid, dtype=np.float32).reshape(1, 100)
        back = np.zeros((1, 16), np.float32) if back is None else np.asarray(back, np.float32).reshape(1, 16)
        tab, _, _, _ = D.prepare(seat, back, self.prep)

        # Same as the notebook's class_proba(): probabilities in class order, averaged over members.
        p = np.zeros(len(self.classes))
        for est in self.estimators:
            pe = np.zeros(len(self.classes))
            pe[est.classes_] = self._forest_proba(est, tab)
            p += pe / len(self.estimators)

        # The 26 engineered features sit at the end of `tab`, in feature_names order.
        feats = {k: float(v) for k, v in zip(self.feature_names[-len(self.engineered):],
                                             tab[0, -len(self.engineered):])}
        seat_load = float(D.threshold(seat, 10, self.prep["seat_thr"]).sum())

        # Leg-cross detection is disabled (see DISABLED_CLASSES): drop that
        # probability mass and let the rest of the distribution renormalise
        # over what's left, so the forest's own next-best guess takes over.
        # A cleanly cross-legged sit is usually a leaf the forest is ~100%
        # confident about, which leaves exactly nothing to renormalise —
        # picking anything from an all-zero array (even a uniform split) is
        # really just argmax-ing array order, and it kept landing on
        # "empty_seat" for people very much sitting down. With nothing left
        # to trust in the forest's own output, fall back to the same
        # explicit, no-leg-cross rules RuleBasedDual uses instead of a tie-break.
        if self._disabled_idx:
            p[self._disabled_idx] = 0.0
            total = p.sum()
            if total > 1e-9:
                p /= total
            else:
                from .dual_rules import _classify
                back_load = float(D.threshold(back, 4, self.prep["back_thr"]).sum())
                fallback = _classify(feats, seat_load, back_load, back_load >= self.back_gate)
                p[:] = 0.0
                p[self.classes.index(fallback)] = 1.0

        return Prediction(
            label=self.classes[int(p.argmax())],
            probs={c: float(v) for c, v in zip(self.classes, p)},
            scores=None,
            gated=seat_load < self.gate,
            features=feats,
            latency_ms=(time.perf_counter() - t0) * 1000,
            total_load=seat_load,
            extra={"backLoad": float(D.threshold(back, 4, self.prep["back_thr"]).sum())})


def load_models(seat_path: Path, backrest_path: Path, dual_path: Path | None = None) -> dict[str, PostureModel]:
    seat = SeatCNN(_load_bundle(seat_path), seat_path)
    back = BackrestSVM(_load_bundle(backrest_path), backrest_path)
    models: dict[str, PostureModel] = {"seat": seat, "backrest": back}
    if dual_path is not None:
        from .dual_rules import RuleBasedDual   # imports PostureModel from here, so kept local
        dual = DualRF(_load_bundle(dual_path), dual_path)
        models["dual"] = dual
        models["dual_rule"] = RuleBasedDual(dual)
    for m in models.values():
        log.info("Loaded %s model: %s (%s), gate %.1f", m.mat, m.bundle["model"], m.path.name, m.gate)
    return models
