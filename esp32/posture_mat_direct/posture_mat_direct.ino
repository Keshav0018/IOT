/*
 * PostureGuard — 10x10 seat mat + 4x4 backrest mat → laptop, directly over the ESP32's own Wi-Fi
 *
 * No router and no internet needed. The ESP32 creates a Wi-Fi network; the
 * laptop joins it and the backend reads frames straight from the board.
 *
 *   1. Flash this sketch and power the ESP32.
 *   2. On the laptop, join Wi-Fi  "PostureGuard-Mat"  (password: posture123).
 *   3. cd backend && SOURCE=direct python -m app      → connects to 192.168.4.1:3333
 *
 * Whoever connects on TCP port 3333 receives binary frames, ~40 per second:
 *   SEND_BACKREST = true  → 118 bytes: 0xAA 0x55 + 100 seat bytes + 16 backrest bytes
 *   SEND_BACKREST = false → 102 bytes: 0xAA 0x55 + 100 seat bytes (the old seat-only format)
 *
 * Byte order is exactly what the scan produces (the same as the USB-serial
 * dual-mat sketch the dual model's data came from):
 *   seat     — column by column: byte 2 + c*10 + r, for column c, row r
 *   backrest — column by column: byte 102 + i*4 + r, for back column i, back row r
 *
 * Want the laptop to keep its internet? Set JOIN_EXISTING_WIFI to true: the
 * board joins your Wi-Fi / phone hotspot instead and appears as posturemat.local
 * (start the backend with ESP_HOST=posturemat.local).
 *
 * Hardware
 *   Columns (driven HIGH in turn): GPIO 15, 2, 4, 5, 18, 19, 21, 22, 23, 13
 *   Seat rows:     CD74HC4067 channels 0-8 and 10
 *   Backrest rows: channels 11-14, driven by seat columns 0, 1, 2, 4 (GPIO 15, 2, 4, 18)
 *   MUX: S0=14 S1=27 S2=26 S3=25; COM=GPIO 34
 *   GPIO 32 is jumpered to GPIO 34: left floating for the seat, pull-down for the backrest
 *   GPIO 34 is on ADC1, which keeps working while Wi-Fi is on (ADC2 does not).
 */

#include <WiFi.h>
#include <ESPmDNS.h>
#include "driver/gpio.h"

// ───────────────────────────── Configure me ─────────────────────────────
const bool JOIN_EXISTING_WIFI = false;

const char* AP_SSID = "PostureGuard-Mat";      // the network the ESP32 creates
const char* AP_PASS = "posture123";            // at least 8 characters

const char* WIFI_SSID = "YOUR_WIFI_SSID";      // only used when JOIN_EXISTING_WIFI
const char* WIFI_PASS = "YOUR_WIFI_PASSWORD";

const uint16_t TCP_PORT = 3333;
const uint16_t FRAME_HZ = 40;

// true  = send seat + backrest (118-byte frames, for the dual model)
// false = send the seat only (102-byte frames, what the current backend reads)
const bool SEND_BACKREST = true;
// ─────────────────────────────────────────────────────────────────────────

const int NUM_SEAT_COLS = 10;
const int NUM_SEAT_ROWS = 10;
const int NUM_BACK_COLS = 4;
const int NUM_BACK_ROWS = 4;
const int SEAT_CELLS = NUM_SEAT_COLS * NUM_SEAT_ROWS;   // 100
const int BACK_CELLS = NUM_BACK_COLS * NUM_BACK_ROWS;   // 16

// Column drive pins
const int COL_PINS[NUM_SEAT_COLS] = { 15, 2, 4, 5, 18, 19, 21, 22, 23, 13 };

// MUX address lines & analog read
const int MUX_S0  = 14;
const int MUX_S1  = 27;
const int MUX_S2  = 26;
const int MUX_S3  = 25;
const int MUX_COM = 34;

// Bridge helper pin (GPIO 32 jumpered to GPIO 34)
#define HELPER_PIN GPIO_NUM_32

const int SEAT_ROW_CH[NUM_SEAT_ROWS] = { 0, 1, 2, 3, 4, 5, 6, 7, 8, 10 };
const int BACK_ROW_CH[NUM_BACK_ROWS] = { 11, 12, 13, 14 };

// Backrest active column indices: 0 (GPIO 15), 1 (GPIO 2), 2 (GPIO 4), 4 (GPIO 18)
const int BACK_COL_INDICES[NUM_BACK_COLS] = { 0, 1, 2, 4 };

// Calibration settings — the dual model was trained on data scaled exactly
// like this, so change them only if you retrain.
const float SEAT_GAIN = 4.5f;      // Aggressive 4.5x multiplier for bottom rest
const int   SEAT_FLOOR_BOOST = 12; // Base offset to lift faint touches into view
const float BACK_ATTEN = 0.18f;    // Heavy attenuation for 45k backrest
const int   BACK_DEADZONE = 320;   // Strict noise threshold

const int SEAT_START = 2;                       // frame[2..101]   seat
const int BACK_START = SEAT_START + SEAT_CELLS; // frame[102..117] backrest

WiFiServer server(TCP_PORT);
WiFiClient laptop;

uint8_t frame[2 + SEAT_CELLS + BACK_CELLS];
uint32_t lastFrame = 0;

inline void setMuxChannel(int ch) {
  digitalWrite(MUX_S0, (ch & 1) ? HIGH : LOW);
  digitalWrite(MUX_S1, (ch & 2) ? HIGH : LOW);
  digitalWrite(MUX_S2, (ch & 4) ? HIGH : LOW);
  digitalWrite(MUX_S3, (ch & 8) ? HIGH : LOW);
}

/** Phase 1: the 10x10 seat mat, GPIO 32 floating. Writes 100 bytes at `out`. */
void scanSeat(uint8_t* out) {
  // Completely disable GPIO 32 so it becomes a pure open circuit
  gpio_set_direction(HELPER_PIN, GPIO_MODE_DISABLE);
  gpio_pulldown_dis(HELPER_PIN);
  delayMicroseconds(35); // Wait for bus line to float freely

  int idx = 0;
  for (int c = 0; c < NUM_SEAT_COLS; c++) {
    digitalWrite(COL_PINS[c], HIGH);
    delayMicroseconds(18); // Settle time for long wire capacitance

    for (int r = 0; r < NUM_SEAT_ROWS; r++) {
      setMuxChannel(SEAT_ROW_CH[r]);
      delayMicroseconds(20);

      int raw = analogRead(MUX_COM);

      // Amplification curve
      if (raw > 15) { // If there is any genuine contact
        int boosted = (int)(raw * SEAT_GAIN) + SEAT_FLOOR_BOOST;
        if (boosted > 4095) boosted = 4095;
        out[idx++] = (uint8_t)(boosted >> 4);
      } else {
        out[idx++] = 0;
      }
    }

    digitalWrite(COL_PINS[c], LOW);
  }
}

/** Phase 2: the 4x4 backrest mat, GPIO 32 pulling down. Writes 16 bytes at `out`. */
void scanBackrest(uint8_t* out) {
  // Turn on GPIO 32 as input with pull-down
  gpio_set_direction(HELPER_PIN, GPIO_MODE_INPUT);
  gpio_pulldown_en(HELPER_PIN);
  delayMicroseconds(35); // Allow ground pull to stabilize

  int idx = 0;
  for (int i = 0; i < NUM_BACK_COLS; i++) {
    int colIdx = BACK_COL_INDICES[i];
    digitalWrite(COL_PINS[colIdx], HIGH);
    delayMicroseconds(20);

    for (int br = 0; br < NUM_BACK_ROWS; br++) {
      setMuxChannel(BACK_ROW_CH[br]);
      delayMicroseconds(25);

      int raw = analogRead(MUX_COM);

      int attenuated = 0;
      if (raw > BACK_DEADZONE) {
        attenuated = (int)((raw - BACK_DEADZONE) * BACK_ATTEN);
      }
      if (attenuated > 4095) attenuated = 4095;

      out[idx++] = (uint8_t)(attenuated >> 4);
    }

    digitalWrite(COL_PINS[colIdx], LOW);
  }

  // Disconnect pull-down before the next seat scan
  gpio_pulldown_dis(HELPER_PIN);
  gpio_set_direction(HELPER_PIN, GPIO_MODE_DISABLE);
}

void startWifi() {
  if (JOIN_EXISTING_WIFI) {
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);                 // lower, steadier latency
    WiFi.begin(WIFI_SSID, WIFI_PASS);
    Serial.printf("Joining Wi-Fi \"%s\"", WIFI_SSID);
    while (WiFi.status() != WL_CONNECTED) {
      delay(300);
      Serial.print('.');
    }
    MDNS.begin("posturemat");
    MDNS.addService("posturemat", "tcp", TCP_PORT);
    Serial.printf("\nConnected — laptop connects to %s:%u (posturemat.local)\n",
                  WiFi.localIP().toString().c_str(), TCP_PORT);
  } else {
    WiFi.mode(WIFI_AP);
    WiFi.softAP(AP_SSID, AP_PASS, 6, 0, 2);   // channel 6, visible, max 2 devices
    WiFi.setSleep(false);
    Serial.printf("Wi-Fi \"%s\" is up — join it, then connect to %s:%u\n",
                  AP_SSID, WiFi.softAPIP().toString().c_str(), TCP_PORT);
  }
}

void setup() {
  Serial.begin(115200);

  for (int c = 0; c < NUM_SEAT_COLS; c++) {
    pinMode(COL_PINS[c], OUTPUT);
    digitalWrite(COL_PINS[c], LOW);
  }
  pinMode(MUX_S0, OUTPUT);
  pinMode(MUX_S1, OUTPUT);
  pinMode(MUX_S2, OUTPUT);
  pinMode(MUX_S3, OUTPUT);

  // Initialize GPIO 32 completely disabled (High-Z floating)
  gpio_reset_pin(HELPER_PIN);
  gpio_set_direction(HELPER_PIN, GPIO_MODE_DISABLE);
  gpio_pulldown_dis(HELPER_PIN);
  gpio_pullup_dis(HELPER_PIN);

  analogReadResolution(12);
  analogSetAttenuation(ADC_11db);

  frame[0] = 0xAA;
  frame[1] = 0x55;

  startWifi();
  server.begin();
  server.setNoDelay(true);
  Serial.printf("Sending %s frames (%u bytes) at %u Hz\n",
                SEND_BACKREST ? "seat + backrest" : "seat-only",
                SEND_BACKREST ? (unsigned)sizeof(frame) : (unsigned)(2 + SEAT_CELLS), FRAME_HZ);
}

void loop() {
  // A new connection from the laptop replaces any stale one.
  WiFiClient incoming = server.accept();
  if (incoming) {
    if (laptop) laptop.stop();
    laptop = incoming;
    laptop.setNoDelay(true);
    Serial.printf("Laptop connected from %s\n", laptop.remoteIP().toString().c_str());
  }

  const uint32_t now = millis();
  if (now - lastFrame < 1000UL / FRAME_HZ) return;
  lastFrame = now;

  scanSeat(frame + SEAT_START);
  scanBackrest(frame + BACK_START);

  const size_t len = SEND_BACKREST ? sizeof(frame) : (size_t)(2 + SEAT_CELLS);
  if (laptop && laptop.connected()) {
    if (laptop.write(frame, len) != len) {
      laptop.stop();
      Serial.println("Laptop disconnected");
    }
  }
}
