"""
Preprocessing for the dual-mat model (seat 10x10 + backrest 4x4).

Copied unchanged from cell 7 of dual_mat_model_training.ipynb, the notebook
that trained dual_best_rf.joblib. Training used exactly this code, so live
frames get exactly the same inputs. Don't edit it here: change the notebook,
retrain, and copy it again.
"""

import numpy as np
import pandas as pd


def threshold(X, size, thr):
    X = np.asarray(X, np.float32).reshape(-1, size, size)
    return np.where(X < thr, 0, X).astype(np.float32)

def clean_normalise(X_thr, min_load):
    Xc = X_thr.copy()
    Xc[Xc.reshape(len(Xc), -1).sum(1) < min_load] = 0          # too little load = no contact on this mat
    tot = Xc.reshape(len(Xc), -1).sum(1)
    Xn = np.divide(Xc, tot[:, None, None], out=np.zeros_like(Xc), where=tot[:, None, None] > 0)
    return Xc, Xn

def mat_features(Xc, Xn, prefix):
    # the same description for either mat; positions run 0-1 so seat and backrest can be compared
    n, size, f = len(Xc), Xc.shape[1], {}
    R, C = np.mgrid[0:size, 0:size] / (size - 1)
    mid, t = size // 2, Xc.reshape(n, -1).sum(1)
    cop_x, cop_y = (Xn * C).sum((1, 2)), (Xn * R).sum((1, 2))            # 0 = left / row 0, 1 = right / last row
    f["log_load"] = np.log1p(t)
    f["area"] = (Xc > 0).reshape(n, -1).sum(1)
    f["peak"] = Xc.reshape(n, -1).max(1)
    f["cop_x"] = np.where(t > 0, cop_x, 0.5)                             # no contact -> neutral centre, not a corner
    f["cop_y"] = np.where(t > 0, cop_y, 0.5)
    f["spread_x"] = np.sqrt((Xn * (C - cop_x[:, None, None]) ** 2).sum((1, 2)))
    f["spread_y"] = np.sqrt((Xn * (R - cop_y[:, None, None]) ** 2).sum((1, 2)))
    f["lr_balance"] = Xn[:, :, mid:].sum((1, 2)) - Xn[:, :, :mid].sum((1, 2))
    f["fb_balance"] = Xn[:, :mid, :].sum((1, 2)) - Xn[:, mid:, :].sum((1, 2))
    P = Xn.reshape(n, -1)
    with np.errstate(divide="ignore", invalid="ignore"):
        f["entropy"] = -np.where(P > 0, P * np.log(np.where(P > 0, P, 1)), 0).sum(1) / np.log(size ** 2)
    return pd.DataFrame(f).add_prefix(prefix)

def engineer(Sc, Sn, Bc, Bn):
    eps = 1e-9
    s, b = mat_features(Sc, Sn, "s_"), mat_features(Bc, Bn, "b_")
    front, rear = Sn[:, :5, :], Sn[:, 5:, :]
    s["s_front_lr"] = (front[:, :, 5:].sum((1, 2)) - front[:, :, :5].sum((1, 2))) / (front.sum((1, 2)) + eps)
    s["s_back_lr"] = (rear[:, :, 5:].sum((1, 2)) - rear[:, :, :5].sum((1, 2))) / (rear.sum((1, 2)) + eps)
    s["s_leg_cross_cue"] = s["s_front_lr"] - s["s_back_lr"]
    st, bt = Sc.reshape(len(Sc), -1).sum(1), Bc.reshape(len(Bc), -1).sum(1)
    b["b_contact"] = (bt > 0).astype(np.float32)
    x = pd.DataFrame({"x_back_share": bt / (st + bt + eps),
                      "x_cop_dx": np.where((st > 0) & (bt > 0), s["s_cop_x"] - b["b_cop_x"], 0.0)})
    return pd.concat([s, b, x], axis=1)

def prepare(seat, back, prep):
    # raw readings -> tabular inputs, seat map, backrest map and global values. Used for training and for live frames.
    Sc, Sn = clean_normalise(threshold(seat, 10, prep["seat_thr"]), prep["seat_min"])
    Bc, Bn = clean_normalise(threshold(back, 4, prep["back_thr"]), prep["back_min"])
    fe = engineer(Sc, Sn, Bc, Bn)
    tab = np.hstack([Sn.reshape(len(Sn), -1)[:, prep["active"]] * 100, Bn.reshape(len(Bn), -1) * 100, fe.to_numpy()]).astype(np.float32)
    glob = np.c_[fe["s_log_load"] / 8, fe["b_log_load"] / 6, fe["x_back_share"], fe["b_contact"]].astype(np.float32)   # fixed scales, roughly 0-1
    return tab, (Sn * 100)[:, None].astype(np.float32), (Bn * 100)[:, None].astype(np.float32), glob
