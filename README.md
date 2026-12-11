# PostureGuard

A 10 × 10 seat mat and a 4 × 4 backrest mat read together by an ESP32. A Random Forest (`dual_best_rf.joblib`) classifies 14 postures from both mats at once, and a live dashboard shows the results. The older single-mat models (seat CNN, backrest SVM) are still available as **Seat** and **Backrest** modes.

```
ESP32 ── MQTT (broker.hivemq.com) ─┐
ESP32 ── direct Wi-Fi ─────────────┼─▶ FastAPI ─▶ seat CNN / backrest SVM ─▶ WebSocket ─▶ React dashboard
simulator · CSV replay ────────────┘                                     └─▶ MQTT <base>/posture
```

| Folder                                                 | What                                                                                |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------- |
| `backend/`                                           | FastAPI server: data sources, feature extraction, model inference, WebSocket + REST |
| `frontend/`                                          | React + Vite dashboard                                                              |
| `esp32/posture_mat_mqtt/`                            | Firmware: WiFi → public MQTT broker                                                |
| `esp32/posture_mat_direct/`                          | Firmware: the ESP32 makes its own Wi-Fi and the laptop connects to it directly      |
| `dual_best_rf.joblib`                                | The seat + backrest model (default). Trained in `dual_mat_model_training.ipynb`   |
| `seat_best_cnn.joblib`, `backrest_best_svm.joblib` | The older single-mat models (loaded from here, or from `backend/models/`)         |

## Quick start

Full run guide, every setting and troubleshooting: **[RUN.md](RUN.md)**.

**Backend**

```bash
cd backend
python3 -m venv .venv && source .venv/bin/activate
pip install torch --index-url https://download.pytorch.org/whl/cpu   # CPU build is plenty
pip install -r requirements.txt

python -m app                     # public MQTT (default)
SOURCE=direct python -m app       # laptop joined the ESP32's own Wi-Fi
SOURCE=sim python -m app          # no hardware: scripted session that triggers real alerts
```

**Dashboard**

```bash
cd frontend
npm install
npm run dev          # http://localhost:5173, talks to the backend on :3000
# or
npm run build        # then just open http://localhost:3000 (the backend serves it)
```

**Firmware** (Arduino IDE, board "ESP32 Dev Module")

- *MQTT* (ESP32 and laptop both online): open `esp32/posture_mat_mqtt`, install **PubSubClient** (Library Manager), set `WIFI_SSID`, `WIFI_PASS` and a unique `BASE_TOPIC`. Start the backend with the same topic, `MQTT_BASE_TOPIC=<your topic> python -m app`.
- *Direct Wi-Fi* (no router or internet needed): flash `esp32/posture_mat_direct`. Join the Wi-Fi **PostureGuard-Mat** (password `posture123`) from the laptop, then run `SOURCE=direct python -m app`. The backend connects to the board at `192.168.4.1:3333` and reconnects by itself if the link drops.
  - To keep the laptop's internet, set `JOIN_EXISTING_WIFI = true` in the sketch. The board then joins your Wi-Fi or phone hotspot instead; start the backend with `ESP_HOST=posturemat.local`.

You can switch the source (MQTT / Direct Wi-Fi / Simulator) and the mode (Seat + back / Seat / Backrest) live from the dashboard header.

## Seat + back mode (default)

`esp32/posture_mat_direct` scans both mats and sends 118-byte frames: `0xAA 0x55` + 100 seat bytes + 16 backrest bytes, in the order the scan produces them. Set `SEND_BACKREST = false` in the sketch to send the old 102-byte seat-only frame instead. The backend detects the frame size by itself.

- The model reads raw counts, so this mode skips gain and body weight. Only the backrest is zeroed: some of its cells read a few counts with nobody on the chair, which would look like back contact. It is zeroed on start and with **Zero mat**, and only while the seat is empty.
- Its preprocessing lives in `backend/app/dual_prep.py`, copied unchanged from cell 7 of the training notebook. If the notebook changes, copy it again.
- The cells go to the model in the order the board sends them. If predictions look wrong for every posture, try the flip buttons under the map. They apply to both mats.
- `SOURCE=replay REPLAY=dual_pressure_dataset_13people.csv` replays the training CSV, which is a good way to check the backend against the notebook.
- The simulator has no backrest data, so in this mode it only exercises the dashboard.

## Seat vs backrest mode

The same mat, mounted on either surface. The mode picks the model and changes how everything is labelled.

|              | Seat                                                             | Backrest                                                          |
| ------------ | ---------------------------------------------------------------- | ----------------------------------------------------------------- |
| Model        | Tiny CNN, 94.5% test accuracy                                    | SVM (RBF), 65.8% (81.9% with no-contact classes merged)           |
| Input        | 3 × 10 × 10: percent-of-load map + row/col coordinate channels | 100 percent-of-load taxels + 17 engineered features, standardised |
| Contact gate | 91.5 counts                                                      | 50 counts                                                         |
| Map rows     | row 0 = front edge (knees)                                       | row 0 = top (shoulder blades)                                     |

Both models predict 9 classes: `upright, lean_left, lean_right, lean_forward, slouch_back, perch_edge, cross_leg_left, cross_leg_right, empty`.

On the backrest, *empty*, *leaning forward* and *perched on the edge* all leave the backrest unloaded. Their feature vectors are identical, so the SVM can't tell them apart. The dashboard reports them together as **No back contact** instead of guessing.

## Configuration

Everything has a default. Set these as environment variables when starting the backend.

| Variable                                                     | Default                          |                                                                                                                         |
| ------------------------------------------------------------ | -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `SOURCE`                                                   | `mqtt`                         | `mqtt`, `direct`, `sim`, `replay`                                                                               |
| `MAT_MODE`                                                 | `dual`                         | `dual`, `seat` or `backrest`                                                                                      |
| `PORT`                                                     | `3000`                         |                                                                                                                         |
| `MQTT_HOST` / `MQTT_PORT`                                | `broker.hivemq.com` / `1883` | `MQTT_USER` / `MQTT_PASS` if your broker needs them                                                                 |
| `MQTT_BASE_TOPIC`                                          | `postureguard/ipd-mat-01`      | Must match `BASE_TOPIC` in the sketch                                                                                 |
| `MQTT_PUBLISH_RESULTS`                                     | `1`                            | Publish model output to `<base>/posture`                                                                              |
| `ESP_HOST` / `ESP_PORT`                                  | `192.168.4.1` / `3333`       | Where to reach the ESP32 in direct mode                                                                                 |
| `REPLAY` / `REPLAY_MS`                                   | – / `1200`                    | CSV capture `label,r0c0,…,r9c9`                                                                                      |
| `BODY_WEIGHT_KG`                                           | `70`                           | Feeds the backrest SVM's `load_per_kg`                                                                                |
| `MODEL_GAIN`                                               | `1.0`                          | Scales the mat into training units                                                                                      |
| `AUTO_TARE`                                                | `1`                            | Zero the mat on start (keep it unloaded for ~2 s)                                                                       |
| `SEAT_TRANSPOSE` / `SEAT_FLIP_ROWS` / `SEAT_FLIP_COLS` | `1` / `0` / `1`            | Seat mounting: the mat's right edge is the seat front, its left edge the back (a 90° turn). Also toggleable on the map |
| `TRANSPOSE` / `FLIP_ROWS` / `FLIP_COLS`                | `0`                            | Backrest mounting; also toggleable on the map                                                                           |
| `DUAL_TRANSPOSE` / `DUAL_FLIP_ROWS` / `DUAL_FLIP_COLS` | `1` / `1` / `1`            | Dual mode mounting (moves the seat + backrest grids together); corrects this board's mirroring, toggleable on the map |
| `MODEL_DIR`                                                | repo root                        | Folder holding the `.joblib` files                                                                                    |

## MQTT topics

Everything lives under `MQTT_BASE_TOPIC`.

| Topic              | Direction        | Payload                                                                                                                     |
| ------------------ | ---------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `<base>/frame`   | ESP32 → server  | 102 bytes `0xAA 0x55` + 100 × uint8. Also accepted: the 100 bytes alone, or JSON `{"g":[100 numbers], "max":255\|4095}` |
| `<base>/status`  | ESP32 → server  | Retained JSON `{"online","ip","rssi","fps","uptime"}`. The last-will message sets `online:false`                        |
| `<base>/posture` | server → anyone | Retained JSON `{"mode","posture","confidence","score","model","t"}`                                                       |

## API

- `WS /ws`
  - The server sends `hello` (models, status), then a `frame` message per frame (up to 25/s) and `status` updates.
  - The client sends commands: `{"type":"setMode","mode":"backrest"}`, `setSource`, `tare`, `setOrientation`, `setCalibration`, `resetSession`.
- `GET /api/status`, `/api/models`, `/api/latest`, `/api/health`
- `POST /api/mode`, `/api/source`, `/api/tare`, `/api/orientation`, `/api/calibration`, `/api/session/reset`
- `POST /api/predict` with `{"grid":[100 numbers], "mode":"seat"}` runs a model on any frame you send. Interactive docs are at `/docs`.

## About the models

The `.joblib` bundles contain weights and metadata but not the preprocessing code, so `backend/app/features.py` rebuilds it:

- **Backrest SVM.** Every feature definition was recovered from the bundle's scaler statistics and support vectors (which are real training samples). It reproduces those samples exactly. `tests/test_models.py` checks this.
- **Seat CNN.** The input format (percent map + CoordConv channels) and the layer layout were confirmed against the network's BatchNorm statistics. An empty mat classifies as `empty`, and each simulator shape is classified correctly.
- **Units.** Models expect 8-bit counts, i.e. the ESP32's 12-bit ADC shifted right by 4. Both sketches send exactly that. 12-bit JSON frames are rescaled automatically.
- **Calibration.** If the mat reads much lighter or heavier than the training data, the *Model features* card flags features more than 3σ from the training mean. Adjust *Input gain* and *Body weight* in the model card.

Run the tests: `cd backend && python -m pytest -q`.

## Notes

- 3D figure: the dashboard loads `frontend/public/boy_sitting.glb` (a Mixamo-rigged avatar; one upright frame of its seated clip is the base pose) and falls back to a built-in mannequin if the file is missing. Static assets belong in `frontend/public/`, because `npm run build` empties `frontend/dist/`.
- `backend/pressure_dataset_20260805_131555.csv` is an early capture you can play back with `SOURCE=replay REPLAY=pressure_dataset_20260805_131555.csv python -m app`.

## App: alerts, AI coach, install

The dashboard has four tabs: **Live** (the dashboard above), **Alerts**, **AI Coach** and **Settings**.

- **Alerts** come from the backend (`backend/app/alerts.py`) over the WebSocket while the app is open: poor posture held too long, leaning to one side, a low average score, break reminders, good-posture streaks, and the sensor going offline. Each shows as a pop-up with a chime, and as a system notification when the window is in the background (allow notifications in Settings). Thresholds are editable in Settings and saved per device.
- **Simulator (`SOURCE=sim`)** plays a scripted sitting session (`backend/app/sources/sim_source.py`) that loops every 7½ min (Seat + back). Its poor postures are held long enough to fire real alerts with the default thresholds: the first at about 1:30, then roughly every 1½–3 min. In Seat + back mode it replays real frames from the 13-person dataset (`sim_dual.npz`), so both the ML and rule-based detectors recognise every step. The Alerts tab shows the script's timeline with expected-alert markers, a live monitor of every rule's timer, and a "How alerts work" guide.
- **AI Coach** uses Groq. Put `GROQ_API_KEY` (and optionally `GROQ_MODEL`, default `openai/gpt-oss-120b`) in `backend/.env`; see `backend/.env.example`. The key stays on the backend, and only session totals are sent to Groq (`GET /api/ai/summary` shows exactly what's sent).
- **Install (PWA):** after `npm run build`, open `http://localhost:3000` and use "Install app". On another device, `http://<laptop-ip>:3000` works in the browser, but installing and system notifications need HTTPS there.
