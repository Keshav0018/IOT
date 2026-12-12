# How to run PostureGuard

Everything you need to start the app, on a laptop or a phone, with or without the ESP32 mat.

---

## Quick start (already set up)

```bash
cd ~/ipd/frontend && npm run build                      # only after frontend changes
cd ~/ipd/backend  && SOURCE=sim .venv/bin/python -m app    # demo data, no hardware
```

Open **http://localhost:3000** on the laptop, or **http://<laptop-ip></laptop>:3000** on a phone on the same Wi‑Fi (see [Open it on a phone](#open-it-on-a-phone)).

Stop with `Ctrl+C`.

---

## 1. One-time setup

Needs **Python 3.11+** and **Node 18+** (tested with Python 3.13 and Node 22).

**Backend**

```bash
cd ~/ipd/backend
python3 -m venv .venv
.venv/bin/pip install torch --index-url https://download.pytorch.org/whl/cpu   # CPU build is enough
.venv/bin/pip install -r requirements.txt
```

**Frontend**

```bash
cd ~/ipd/frontend
npm install
npm run build
```

**Secrets and settings**

```bash
cp ~/ipd/backend/.env.example ~/ipd/backend/.env
```

Then edit `backend/.env` and put in the Groq key for the AI coach:

```ini
GROQ_API_KEY=your-groq-key
GROQ_MODEL=openai/gpt-oss-120b
```

`backend/.env` is git-ignored. Never commit it or share the key. Any other setting from [All settings](#5-all-settings) can go in this file too, so you don't have to type it every time.

---

## 2. Choose where the data comes from

The backend's `SOURCE` decides where pressure frames come from. You can also switch while the app is running: **Settings → Device & sensors → Data source**.

| Source                   | Command                                                                                      | Needs                                                                   | Mats                                                        |
| ------------------------ | -------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------- |
| **Simulator**      | `SOURCE=sim .venv/bin/python -m app`                                                       | Nothing                                                                 | Seat + back, seat or backrest                               |
| **Direct Wi‑Fi**  | `SOURCE=direct .venv/bin/python -m app`                                                    | ESP32 running `esp32/posture_mat_direct`; laptop joined to its Wi‑Fi | **Seat + back** ✅                                    |
| **MQTT** (default) | `.venv/bin/python -m app`                                                                  | ESP32 running `esp32/posture_mat_mqtt`, on a Wi‑Fi with internet     | **Seat only** (that sketch doesn't send the backrest) |
| **Replay**         | `SOURCE=replay REPLAY="../dual_pressure_dataset_13people (1).csv" .venv/bin/python -m app` | A recorded CSV                                                          | Whatever the CSV holds                                      |

Run every command from `~/ipd/backend`.

### Simulator: demo with alerts

```bash
cd ~/ipd/backend
SOURCE=sim .venv/bin/python -m app
```

This plays a scripted 7½-minute sitting session that repeats. In Seat + back mode it uses real recordings from the 13-person dataset. Its poor postures are held long enough to trigger real alerts:

| Time in the loop | Alert                                    |
| ---------------- | ---------------------------------------- |
| 1:30             | Poor posture (slouching left)            |
| 2:30             | Side lean                                |
| 4:25             | Poor posture (perched / leaning forward) |
| 6:18             | Low average score                        |
| 6:35             | Poor posture (slouching right)           |

The **Alerts** tab shows this timeline live, with countdowns.

### Direct Wi‑Fi: real seat + backrest mats, no internet

1. In the Arduino IDE (board "ESP32 Dev Module"), flash `esp32/posture_mat_direct/posture_mat_direct.ino`.
2. Power the ESP32. It creates a Wi‑Fi network:
   - **Name:** `PostureGuard-Mat`
   - **Password:** `posture123`
3. Connect the laptop to `PostureGuard-Mat`.
4. Start the backend:
   ```bash
   cd ~/ipd/backend
   SOURCE=direct .venv/bin/python -m app
   ```
5. Open **http://localhost:3000**. In the Live tab, choose **Seat + back**.

The laptop has no internet while on that network, so the AI coach won't work. To keep internet, set `JOIN_EXISTING_WIFI = true` and your Wi‑Fi name and password at the top of the sketch. The ESP32 then joins your router: set `ESP_HOST` to the IP it prints on the Serial Monitor.

### MQTT: ESP32 over the internet

1. At the top of `esp32/posture_mat_mqtt/posture_mat_mqtt.ino`, set:
   ```cpp
   const char* WIFI_SSID  = "your-wifi";
   const char* WIFI_PASS  = "your-password";
   const char* BASE_TOPIC = "postureguard/ipd-mat-01";   // must match MQTT_BASE_TOPIC
   ```
2. Flash it, power the ESP32 and wait for it to join the Wi‑Fi.
3. Start the backend:
   ```bash
   cd ~/ipd/backend
   .venv/bin/python -m app
   ```
4. In the app, choose **Seat** as the mat placement. This sketch sends the seat mat only.

`broker.hivemq.com` is public. Anyone who knows the topic can read it, so keep the topic name unusual.

---

## 3. Open it on a phone

The phone must be on the **same Wi‑Fi** as the laptop.

1. Find the laptop's IP:
   ```bash
   ipconfig getifaddr en0          # e.g. 192.168.1.8
   ```
2. On the phone, open **http://<that-ip></that>:3000**, e.g. http://192.168.1.8:3000.

After `npm run build`, refresh the page on the phone to get the new version.

Over plain `http://` on the network, phones can't **install** the app or show **system notifications**. In-app alert banners, sound and vibration still work. Installing needs `https://` or `localhost`.

---

## 4. Development mode (live reload)

When you're changing the frontend code:

```bash
# Terminal 1: backend
cd ~/ipd/backend && SOURCE=sim .venv/bin/python -m app

# Terminal 2: frontend with hot reload
cd ~/ipd/frontend && npx vite --port 5173 --host 0.0.0.0
```

Open **http://localhost:5173** (or http://<laptop-ip></laptop>:5173 on the phone). Pages reload on save.

When you're done, run `npm run build` so that port 3000 serves the new version.

---

## Calibrate to your body (Calibrated mode)

Needs the **real mat** in **Seat + back** (the simulator plays its own script and can't follow the steps).

1. Live tab → **Detector** → **Calibrated**, or press **Calibrate**. (Also under Settings → Device & sensors.)
2. **Stand up**: the mat zeroes itself, then sit down.
3. For each of the 9 postures, **copy the 3D figure**, press **I'm in position: start**, and hold still while the ring fills (10 s). The ring pauses and tells you what to fix if you're not in position (e.g. "Move your back off the backrest").
4. **Round 2**: stand up, sit down, and do them once more (8 s each). This round is used to test the calibration fairly.
5. Check the results (**Calibrated vs Model only**). Press **Redo** for any posture marked weak, then **Save and turn on**.

Calibrations are saved in `backend/profiles/` (git-ignored, one file per person). Switch or delete them in Settings → Device & sensors → Personal calibration. Switch back to **ML** at any time.

---

## 5. All settings

Put any of these in `backend/.env` (one `NAME=value` per line), or in front of the command: `SOURCE=sim MAT_MODE=seat .venv/bin/python -m app`. Values set in the shell win over the file.

**Server and data**

| Setting         | Default     | What it does                                                               |
| --------------- | ----------- | -------------------------------------------------------------------------- |
| `SOURCE`      | `mqtt`    | `sim`, `direct`, `mqtt` or `replay`                                |
| `MAT_MODE`    | `dual`    | `dual` (seat + back), `seat` or `backrest`                           |
| `DUAL_ENGINE` | `ml`      | Seat + back detector: `ml` (random forest) or `rule`                   |
| `PORT`        | `3000`    | Port the app is served on                                                  |
| `HOST`        | `0.0.0.0` | `0.0.0.0` lets phones on the Wi‑Fi connect; `127.0.0.1` = laptop only |
| `MAX_EMIT_HZ` | `25`      | Max frames per second sent to the screen                                   |

**AI coach**

| Setting          | Default                 | What it does                             |
| ---------------- | ----------------------- | ---------------------------------------- |
| `GROQ_API_KEY` | —                      | Groq key; without it the AI coach is off |
| `GROQ_MODEL`   | `openai/gpt-oss-120b` | Groq model to use                        |

**MQTT**

| Setting                       | Default                     | What it does                                    |
| ----------------------------- | --------------------------- | ----------------------------------------------- |
| `MQTT_HOST`                 | `broker.hivemq.com`       | Broker address                                  |
| `MQTT_PORT`                 | `1883`                    | Broker port                                     |
| `MQTT_USER` / `MQTT_PASS` | —                          | Only for a private broker                       |
| `MQTT_BASE_TOPIC`           | `postureguard/ipd-mat-01` | Must match `BASE_TOPIC` in the ESP32 sketch   |
| `MQTT_PUBLISH_RESULTS`      | `true`                    | Publish the detected posture back to the broker |

**Direct Wi‑Fi**

| Setting      | Default         | What it does   |
| ------------ | --------------- | -------------- |
| `ESP_HOST` | `192.168.4.1` | ESP32 address  |
| `ESP_PORT` | `3333`        | ESP32 TCP port |

**Replay**

| Setting       | Default  | What it does                  |
| ------------- | -------- | ----------------------------- |
| `REPLAY`    | —       | Path to a CSV to replay       |
| `REPLAY_MS` | `1200` | Delay between replayed frames |

**Models**

| Setting            | Default                      | What it does             |
| ------------------ | ---------------------------- | ------------------------ |
| `SEAT_MODEL`     | `seat_best_cnn.joblib`     | Seat-only model file     |
| `BACKREST_MODEL` | `backrest_best_svm.joblib` | Backrest-only model file |
| `DUAL_MODEL`     | `dual_best_rf.joblib`      | Seat + back model file   |

**Signal**

| Setting            | Default  | What it does                                             |
| ------------------ | -------- | -------------------------------------------------------- |
| `AUTO_TARE`      | `true` | Zero the mat on start (keep the seat empty for a second) |
| `MODEL_GAIN`     | `1.0`  | Pressure gain (single-mat modes)                         |
| `BODY_WEIGHT_KG` | `70`   | Body weight used by the seat model                       |

**Orientation**

| Setting                                                                   | Default                       | What it does                             |
| ------------------------------------------------------------------------- | ----------------------------- | ---------------------------------------- |
| `SEAT_TRANSPOSE`, `SEAT_FLIP_ROWS`, `SEAT_FLIP_COLS`                | `true`, `false`, `true` | Seat mat orientation (seat mode)         |
| `DUAL_TRANSPOSE`, `DUAL_FLIP_ROWS`, `DUAL_FLIP_COLS`                | `true`, `true`, `true`  | Seat orientation in Seat + back mode     |
| `DUAL_BACK_TRANSPOSE`, `DUAL_BACK_FLIP_ROWS`, `DUAL_BACK_FLIP_COLS` | `true`, `false`, `true` | Backrest orientation in Seat + back mode |
| `TRANSPOSE`, `FLIP_ROWS`, `FLIP_COLS`                               | `false`                     | Backrest-only mode orientation           |

If the pressure map looks mirrored, fix it live with the **⇅ Front/back**, **⇄ Left/right** and **⤡ Swap axes** buttons under the pressure map on the Live tab, rather than editing these.

**Alert thresholds** (how long before each alert) are set in the app: **Settings → Alert rules**. They're saved on each device.

---

## 6. Troubleshooting

| Problem                               | Fix                                                                                                                                                |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Address already in use`            | The app is already running. Stop it: `kill $(lsof -ti:3000)`, then start again.                                                                  |
| Phone can't open the page             | Same Wi‑Fi as the laptop? Right IP (`ipconfig getifaddr en0`)? Backend running? The macOS firewall must allow incoming connections for Python.  |
| Phone shows the old version           | Run `npm run build`, then refresh on the phone. If it's installed to the home screen, close and reopen it.                                       |
| "No data from the mat"                | Check the ESP32 is powered. For Direct, check the laptop is on `PostureGuard-Mat`. For MQTT, check the topic matches and the ESP32 has internet. |
| Pressure map stays empty              | Get off the seat for a second so it can zero (tare), or press **Zero mat** under the pressure map on the Live tab.                           |
| AI coach says it isn't configured     | Add `GROQ_API_KEY` to `backend/.env` and restart the backend.                                                                                  |
| `ModuleNotFoundError` when starting | Use `.venv/bin/python`, not the system `python`, and run from `~/ipd/backend`.                                                               |
| No alerts in the simulator            | Wait about 1½ min after starting. Check Alerts aren't snoozed and the rules are on (Settings → Alert rules).                                     |
