"""
Personal calibration for the Seat + back mat ("Calibrated" detector).

A guided session records the user holding each main posture, in two rounds.
A small personal model is fitted on the same seat + backrest features the
dual forest uses, and live the two are combined: the calibration decides
between the postures it has seen, the forest stays the safety net for
anything that doesn't look like a recorded posture.

Why it generalises instead of memorising one sitting:
  * few, scale-free inputs: the forest's 26 engineered features (balance,
    spread, backrest share …) plus a coarse 5x5 seat map and the 4x4 backrest
    map, all normalised by total load, so body weight and sensor drift matter less;
  * a model with few parameters: shrinkage LDA, which learns each posture's
    average pattern and natural spread, regularised automatically (Ledoit-Wolf);
  * augmentation: every frame is also seen shifted by a cell, 20 % lighter or
    heavier, and with sensor noise, like sitting a little off-centre on another day;
  * an honest test: it trains on round 1 and tests on round 2 (and the other
    way round), a sitting it never saw, and that number picks the blend weight;
  * an "unknown" check: a frame far from every recorded posture is left to the forest.
"""

from __future__ import annotations

import json
import logging
import re
import time
import uuid
from collections import deque
from dataclasses import dataclass, field
from pathlib import Path

import joblib
import numpy as np

from . import dual_prep as D
from .ml import Prediction

log = logging.getLogger("posture.calibration")

# (label, short title, what to do, backrest expected: True on / False off / None either)
POSTURES = [
    ("upright_ergonomic", "Sit up straight",
     "Hips all the way back, lower back against the backrest, feet flat, weight even on both sides.", True),
    ("normal_relaxed", "Sit relaxed",
     "Sit the way you do when you're comfortable, back resting lightly on the backrest.", True),
    ("lean_back_recline", "Recline",
     "Lean back into the backrest as if relaxing. Keep your hips on the seat.", True),
    ("lean_left", "Lean to the left",
     "Move your back off the backrest and lean your body to the left, weight on your left hip.", False),
    ("lean_right", "Lean to the right",
     "Move your back off the backrest and lean your body to the right, weight on your right hip.", False),
    ("lean_forward_no_back", "Lean forward",
     "Lean towards the desk as if reading the screen closely. Back off the backrest.", False),
    ("perch_front_edge", "Perch on the edge",
     "Slide forward and sit on the front edge of the seat. Back off the backrest.", False),
    ("slouch_lumbar_left", "Slouch to the left",
     "Slide your hips forward and slump down against the backrest, sagging to the left.", True),
    ("slouch_lumbar_right", "Slouch to the right",
     "Slide your hips forward and slump down against the backrest, sagging to the right.", True),
]
LABELS = [p[0] for p in POSTURES]
ROUND_SECONDS = {1: 10.0, 2: 8.0}
SETTLE_S = 1.0             # ignore the first second of a take (still settling)
SAMPLE_HZ = 5.0            # frames 40 ms apart are near-identical; keep 5 a second
MIN_SAMPLES = 20           # fewer good samples than this → the take should be redone
TIMEOUT_FACTOR = 3.0       # a take ends after this × its length even if it never got enough
AUG_COPIES = 4
WEIGHTS = (0.2, 0.35, 0.5, 0.6, 0.7, 0.8, 0.9)   # share of the calibration in the blend; picked by the honest test
EPS = 0.01
WEAK_BELOW = 0.8           # per-posture accuracy below this is flagged for a redo


# ───────────────────────────── features ─────────────────────────────

def features(seats: np.ndarray, backs: np.ndarray, prep: dict, n_engineered: int) -> np.ndarray:
    """Seat (n,100) + backrest (n,16) maps, zero-referenced as the forest sees them,
    → engineered features + coarse normalised seat map + normalised backrest map."""
    seats = np.asarray(seats, np.float32).reshape(-1, 100)
    backs = np.asarray(backs, np.float32).reshape(-1, 16)
    tab, sn, bn, _ = D.prepare(seats, backs, prep)
    n = len(seats)
    eng = tab[:, -n_engineered:]
    seat5 = sn[:, 0].reshape(n, 5, 2, 5, 2).mean((2, 4)).reshape(n, 25)
    return np.hstack([eng, seat5, bn[:, 0].reshape(n, 16)]).astype(np.float64)


def _shift(g: np.ndarray, dy: int, dx: int) -> np.ndarray:
    out = np.zeros_like(g)
    h, w = g.shape[-2:]
    out[..., max(dy, 0):h + min(dy, 0), max(dx, 0):w + min(dx, 0)] = \
        g[..., max(-dy, 0):h + min(-dy, 0), max(-dx, 0):w + min(-dx, 0)]
    return out


def augment(seats, backs, rng, copies: int = AUG_COPIES, seat_min: float = 50.0, seat_thr: float = 5.0):
    """Realistic variations: off-centre by a cell, lighter/heavier, sensor noise."""
    S = np.asarray(seats, np.float64).reshape(-1, 10, 10)
    B = np.asarray(backs, np.float64).reshape(-1, 16)
    out_s, out_b, keep = [S], [B], [np.arange(len(S))]
    for _ in range(copies):
        dy = rng.integers(-1, 2, len(S))
        dx = rng.integers(-1, 2, len(S))
        s = np.empty_like(S)
        for i in range(len(S)):
            s[i] = _shift(S[i], int(dy[i]), int(dx[i]))
        s *= rng.uniform(0.8, 1.2, (len(S), 1, 1))
        s = np.clip(s + rng.normal(0, 1.0, s.shape) * (s > 0), 0, None)
        b = np.clip(B * rng.uniform(0.8, 1.2, (len(B), 1)) + rng.normal(0, 0.5, B.shape) * (B > 0), 0, None)
        ok = np.where(s >= seat_thr, s, 0).reshape(len(s), -1).sum(1) >= seat_min * 1.2   # still clearly seated
        out_s.append(s[ok]); out_b.append(b[ok]); keep.append(np.arange(len(S))[ok])
    return np.concatenate(out_s).reshape(-1, 100), np.concatenate(out_b), np.concatenate(keep)


# ───────────────────────────── model ─────────────────────────────

def fit(X: np.ndarray, y: np.ndarray) -> dict:
    from sklearn.discriminant_analysis import LinearDiscriminantAnalysis
    from sklearn.preprocessing import StandardScaler
    scaler = StandardScaler().fit(X)
    Z = scaler.transform(X)
    lda = LinearDiscriminantAnalysis(solver="eigen", shrinkage="auto").fit(Z, y)
    P = lda.transform(Z)
    centroids, limits = {}, {}
    for c in lda.classes_:
        pc = P[y == c]
        centroids[c] = pc.mean(0)
        d = np.linalg.norm(pc - centroids[c], axis=1)
        limits[c] = max(float(np.quantile(d, 0.975)) * 1.5, 1e-6)
    return {"scaler": scaler, "lda": lda, "centroids": centroids, "limits": limits}


def calib_proba(m: dict, X: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """→ (probabilities over m['lda'].classes_, unknown flags, distance ratios)."""
    Z = m["scaler"].transform(X)
    p = m["lda"].predict_proba(Z)
    P = m["lda"].transform(Z)
    classes = m["lda"].classes_
    top = classes[p.argmax(1)]
    ratio = np.array([np.linalg.norm(P[i] - m["centroids"][c]) / m["limits"][c] for i, c in enumerate(top)])
    return p, ratio > 1.0, ratio


def blend(p_cal: dict[str, float], p_rf: dict[str, float], w: float) -> dict[str, float]:
    """Log-linear pool of the calibration and the forest, over the forest's classes."""
    logs = {c: w * np.log(p_cal.get(c, 0.0) + EPS) + (1 - w) * np.log(v + EPS) for c, v in p_rf.items()}
    top = max(logs.values())
    ex = {c: float(np.exp(v - top)) for c, v in logs.items()}
    s = sum(ex.values())
    return {c: v / s for c, v in ex.items()}


def train(takes: dict, rf, rng_seed: int = 7) -> tuple[dict, dict]:
    """takes: {(label, round): {"seats": [...], "backs": [...]}} → (model, report)."""
    rng = np.random.default_rng(rng_seed)
    n_eng = len(rf.engineered)
    prep = rf.prep
    rows = []                              # (label, round, seat, back)
    for (label, rnd), t in takes.items():
        for s, b in zip(t["seats"], t["backs"]):
            rows.append((label, rnd, s, b))
    if not rows:
        raise ValueError("Nothing recorded yet")
    labels = np.array([r[0] for r in rows])
    rounds = np.array([r[1] for r in rows])
    seats = np.array([r[2] for r in rows], np.float64)
    backs = np.array([r[3] for r in rows], np.float64)
    present = [l for l in LABELS if (labels == l).any()]
    if len(present) < 2:
        raise ValueError("Record at least two postures")

    def fit_on(mask):
        s, b, idx = augment(seats[mask], backs[mask], rng, seat_min=rf.gate, seat_thr=rf.noise_threshold)
        return fit(features(s, b, prep, n_eng), labels[mask][idx])

    # The forest's view of every sample, for the comparison and the blend.
    rf_probs = []
    for s, b in zip(seats, backs):
        pr = rf.predict(s, back=b)
        rf_probs.append({"empty_seat": 1.0} if pr.gated else pr.probs)
    rf_probs = [{c: p.get(c, 0.0) for c in rf.classes} for p in rf_probs]

    # Honest test: train on one round, test on the other. With one round only,
    # fall back to training on the start of each take and testing on its end.
    folds, method = [], "rounds"
    if len(set(rounds.tolist())) >= 2:
        for r in sorted(set(rounds.tolist())):
            folds.append((rounds != r, rounds == r))
    else:
        method = "split"
        test = np.zeros(len(rows), bool)
        for l in present:
            idx = np.where(labels == l)[0]
            test[idx[int(len(idx) * 0.6):]] = True
        folds.append((~test, test))

    preds = {"cal": [], "rf": [], **{w: [] for w in WEIGHTS}}
    truth = []
    for tr, te in folds:
        if len(set(labels[tr].tolist())) < 2 or not te.any():
            continue
        m = fit_on(tr)
        X = features(seats[te], backs[te], prep, n_eng)
        p, unknown, _ = calib_proba(m, X)
        cls = list(m["lda"].classes_)
        for k, i in enumerate(np.where(te)[0]):
            pc = dict(zip(cls, p[k]))
            truth.append(labels[i])
            preds["cal"].append(cls[int(p[k].argmax())])
            preds["rf"].append(max(rf_probs[i], key=rf_probs[i].get))
            for w in WEIGHTS:
                pb = blend(pc, rf_probs[i], 0.0 if unknown[k] else w)
                preds[w].append(max(pb, key=pb.get))
    truth = np.array(truth)

    def acc(pred):
        return float((np.array(pred) == truth).mean()) if len(truth) else None

    if len(truth):
        scores = {w: acc(preds[w]) for w in WEIGHTS}
        best = max(scores.values())
        weight = min((w for w in WEIGHTS if scores[w] >= best - 1e-9), key=lambda w: abs(w - 0.7))
    else:
        weight = 0.7
    comb = np.array(preds[weight]) if len(truth) else np.array([])

    per = []
    for l, title, _, _ in POSTURES:
        if l not in present:
            continue
        mask = truth == l
        n = int(mask.sum())
        a = float((comb[mask] == l).mean()) if n else None
        wrong = {}
        for p_ in comb[mask]:
            if p_ != l:
                wrong[p_] = wrong.get(p_, 0) + 1
        confused = max(wrong, key=wrong.get) if wrong else None
        per.append({"label": l, "title": title, "accuracy": a, "tested": n,
                    "confusedWith": confused, "confusedShare": (wrong[confused] / n) if confused else 0.0,
                    "calibOnly": float((np.array(preds["cal"])[mask] == l).mean()) if n else None,
                    "modelOnly": float((np.array(preds["rf"])[mask] == l).mean()) if n else None,
                    "weak": a is not None and a < WEAK_BELOW})

    model = fit_on(np.ones(len(rows), bool))
    report = {
        "method": method,
        "combined": acc(comb) if len(truth) else None,
        "calibOnly": acc(preds["cal"]),
        "modelOnly": acc(preds["rf"]),
        "weight": weight,
        "postures": per,
        "samples": {l: int((labels == l).sum()) for l in present},
        "tested": int(len(truth)),
    }
    return model, report


# ───────────────────────────── live detector ─────────────────────────────

class CalibratedDual:
    """Drop-in for DualRF in Pipeline._process_dual: the forest, sharpened by
    one person's calibration. Same classes, gates and features as the forest."""

    score_kind = "probability"
    inputs_description = ("Your calibration (balance, spread and backrest features, plus coarse seat "
                          "and backrest maps) combined with the dual Random Forest")

    def __init__(self, rf, profile: dict):
        self.rf = rf
        self.profile = profile
        self.m = profile["model"]
        self.weight = float(profile["report"].get("weight", 0.7))
        self.cal_classes = list(self.m["lda"].classes_)
        self.path = rf.path
        self.mat = "dual"
        self.classes = rf.classes
        self.prep = rf.prep
        self.noise_threshold = rf.noise_threshold
        self.gate = rf.gate
        self.back_noise_threshold = rf.back_noise_threshold
        self.back_gate = rf.back_gate
        self.feature_names = rf.feature_names
        self.engineered = rf.engineered
        self.bundle = {"model": f"Calibrated · {profile['name']}", "model_key": "calibrated",
                       "mat": "dual", "classes": rf.classes}

    def meta(self) -> dict:
        m = dict(self.rf.meta())
        r = self.profile["report"]
        m.update({"name": self.bundle["model"], "key": "calibrated", "inputs": self.inputs_description,
                  "scoreKind": self.score_kind,
                  "profile": {"id": self.profile["id"], "name": self.profile["name"],
                              "created": self.profile["created"], "accuracy": r.get("combined"),
                              "modelOnly": r.get("modelOnly"), "weight": self.weight}})
        return m

    def predict(self, grid: np.ndarray, weight_kg: float = 0.0, back: np.ndarray | None = None) -> Prediction:
        t0 = time.perf_counter()
        base = self.rf.predict(grid, back=back)
        if base.gated:
            return base
        b = np.zeros(16) if back is None else back
        x = features(np.asarray(grid).reshape(1, 100), np.asarray(b).reshape(1, 16), self.prep, len(self.engineered))
        p, unknown, ratio = calib_proba(self.m, x)
        p_cal = dict(zip(self.cal_classes, p[0]))
        w = 0.0 if unknown[0] else self.weight
        probs = blend(p_cal, base.probs, w)
        return Prediction(
            label=max(probs, key=probs.get), probs=probs, scores=None, gated=False,
            features=base.features, latency_ms=(time.perf_counter() - t0) * 1000,
            total_load=base.total_load,
            extra={**base.extra, "calibrated": {"weight": w, "unknown": bool(unknown[0]),
                                                "distance": round(float(ratio[0]), 2),
                                                "calibTop": str(self.cal_classes[int(p[0].argmax())])}})


# ───────────────────────────── guided session ─────────────────────────────

@dataclass
class _Take:
    label: str
    round: int
    seconds: float
    expect_back: bool | None
    started: float
    valid_s: float = 0.0
    last_t: float | None = None
    last_sample: float = 0.0
    seats: list = field(default_factory=list)
    backs: list = field(default_factory=list)
    cops: deque = field(default_factory=lambda: deque(maxlen=25))
    done: bool = False


class Calibration:
    """Profiles on disk plus the one guided session in progress (shared by every
    open dashboard, so the phone and the laptop see the same calibration)."""

    def __init__(self, folder: Path, rf):
        self.folder = folder
        self.rf = rf
        self.profiles: dict[str, dict] = {}
        self.active: str | None = None
        self.engine_on = False
        self.takes: dict[tuple[str, int], dict] = {}
        self.take: _Take | None = None
        self.session = False
        self.pending: tuple[dict, dict] | None = None   # trained (model, report), not saved yet
        self.training = False
        self._last_emit = 0.0
        self._load()

    # ── profiles ──
    def _load(self) -> None:
        if not self.folder.is_dir():
            return
        for f in sorted(self.folder.glob("*.joblib")):
            try:
                p = joblib.load(f)
                self.profiles[p["id"]] = p
            except Exception:
                log.exception("Couldn't load calibration profile %s", f.name)
        state = self.folder / "state.json"
        if state.is_file():
            try:
                s = json.loads(state.read_text())
                if s.get("active") in self.profiles:
                    self.active = s["active"]
                    self.engine_on = bool(s.get("engine"))
            except ValueError:
                pass
        if self.profiles:
            log.info("Calibration profiles: %s (active: %s)",
                     ", ".join(p["name"] for p in self.profiles.values()), self.active)

    def _save_state(self) -> None:
        self.folder.mkdir(parents=True, exist_ok=True)
        (self.folder / "state.json").write_text(json.dumps({"active": self.active, "engine": self.engine_on}))

    def detector(self) -> CalibratedDual | None:
        p = self.profiles.get(self.active) if self.active else None
        return CalibratedDual(self.rf, p) if p else None

    def use(self, pid: str | None, engine_on: bool | None = None) -> None:
        if pid is not None and pid not in self.profiles:
            raise ValueError("No such calibration profile")
        self.active = pid
        if engine_on is not None:
            self.engine_on = engine_on
        self._save_state()

    def delete(self, pid: str) -> None:
        p = self.profiles.pop(pid, None)
        if p is None:
            raise ValueError("No such calibration profile")
        (self.folder / f"{pid}.joblib").unlink(missing_ok=True)
        if self.active == pid:
            self.active = None
            self.engine_on = False
        self._save_state()

    def save_pending(self, name: str) -> dict:
        if not self.pending:
            raise ValueError("Train the calibration first")
        model, report = self.pending
        name = (name or "").strip()[:40] or "My calibration"
        slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")[:24] or "profile"
        pid = f"{slug}-{uuid.uuid4().hex[:6]}"
        profile = {"version": 1, "id": pid, "name": name, "created": time.time() * 1000,
                   "model": model, "report": report}
        self.folder.mkdir(parents=True, exist_ok=True)
        joblib.dump(profile, self.folder / f"{pid}.joblib")
        self.profiles[pid] = profile
        self.pending = None
        self.session = False
        self.takes.clear()
        log.info("Saved calibration profile %r (accuracy %s)", name, report.get("combined"))
        return profile

    # ── session ──
    def begin(self) -> None:
        self.session = True
        self.takes.clear()
        self.take = None
        self.pending = None

    def cancel(self) -> None:
        self.session = False
        self.takes.clear()
        self.take = None
        self.pending = None

    def record(self, label: str, rnd: int) -> None:
        spec = next((p for p in POSTURES if p[0] == label), None)
        if spec is None:
            raise ValueError(f"unknown posture {label!r}")
        self.session = True
        self.pending = None
        self.take = _Take(label=label, round=int(rnd), seconds=ROUND_SECONDS.get(int(rnd), 8.0),
                          expect_back=spec[3], started=time.monotonic())

    def stop(self) -> None:
        self.take = None

    def feed(self, out: dict) -> dict | None:
        """One processed frame while a take is running → a progress message (~5 a second)."""
        t = self.take
        if t is None or t.done or out.get("mode") != "dual":
            return None
        now = time.monotonic()
        dt = 0.0 if t.last_t is None else min(now - t.last_t, 0.5)
        t.last_t = now
        back = out.get("back") or {}
        seated = bool(out.get("sitting"))
        touching = bool(back.get("touching"))
        cop = out.get("cop") or {"x": 0, "y": 0}
        t.cops.append((cop["x"], cop["y"]))
        steady = len(t.cops) < 10 or float(np.sqrt(np.var([c[0] for c in t.cops]) + np.var([c[1] for c in t.cops]))) < 0.12
        back_ok = t.expect_back is None or touching == t.expect_back
        valid = seated and back_ok
        if valid:
            t.valid_s += dt
            if t.valid_s >= SETTLE_S and now - t.last_sample >= 1 / SAMPLE_HZ:
                t.last_sample = now
                t.seats.append(np.asarray(out["grid"], np.float32))
                t.backs.append(np.asarray(back.get("grid") or np.zeros(16), np.float32))
        if not seated:
            hint = "Sit fully on the seat"
        elif not back_ok:
            hint = "Rest your back on the backrest" if t.expect_back else "Move your back off the backrest"
        elif not steady:
            hint = "Hold still"
        else:
            hint = "Hold it…"
        finished = t.valid_s >= t.seconds + SETTLE_S or now - t.started >= (t.seconds + SETTLE_S) * TIMEOUT_FACTOR
        if finished:
            t.done = True
            ok = len(t.seats) >= MIN_SAMPLES
            if t.seats:
                self.takes[(t.label, t.round)] = {"seats": t.seats, "backs": t.backs}
            self.take = None
            return {"type": "calib", "label": t.label, "round": t.round, "done": True, "ok": ok,
                    "samples": len(t.seats), "progress": 1.0,
                    "hint": "Got it" if ok else "Not enough steady data in position. Try again"}
        if now - self._last_emit < 0.2:
            return None
        self._last_emit = now
        return {"type": "calib", "label": t.label, "round": t.round, "done": False,
                "progress": min(1.0, max(0.0, t.valid_s - SETTLE_S) / t.seconds),
                "left": max(0.0, t.seconds + SETTLE_S - t.valid_s), "samples": len(t.seats),
                "checks": {"seated": seated, "back": back_ok, "steady": steady}, "recording": valid,
                "hint": hint}

    def train(self) -> dict:
        model, report = train(self.takes, self.rf)
        self.pending = (model, report)
        return report

    def status(self) -> dict:
        active = self.profiles.get(self.active) if self.active else None
        return {
            "postures": [{"label": l, "title": t, "how": h, "back": b} for l, t, h, b in POSTURES],
            "rounds": {str(k): v for k, v in ROUND_SECONDS.items()},
            "profiles": [{"id": p["id"], "name": p["name"], "created": p["created"],
                          "accuracy": p["report"].get("combined"), "modelOnly": p["report"].get("modelOnly")}
                         for p in sorted(self.profiles.values(), key=lambda p: -p["created"])],
            "active": self.active,
            "activeName": active["name"] if active else None,
            "session": {"on": self.session, "training": self.training,
                        "recording": self.take.label if self.take else None,
                        "takes": [{"label": l, "round": r, "samples": len(v["seats"]),
                                   "ok": len(v["seats"]) >= MIN_SAMPLES} for (l, r), v in self.takes.items()],
                        "pending": self.pending[1] if self.pending else None} if self.session else None,
        }
