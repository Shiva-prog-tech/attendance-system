#include "ble_setup.h"

#include <Arduino.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <freertos/FreeRTOS.h>
#include <string.h>

#include <string>

#include "crypto.h"

namespace {

constexpr uint32_t kMaxConnectionMs = 120000;
constexpr size_t kMaxPackage = 512;
constexpr uint16_t kCommit = 0xFFFF;

portMUX_TYPE lock = portMUX_INITIALIZER_UNLOCKED;  // guards everything shared between the two tasks below

const beaconsync::Identity* identity = nullptr;
blesetup::Hooks hooks{};
BLEServer* server = nullptr;

uint8_t nonce[beaconsync::kNonceLen];
uint8_t result[beaconsync::kResultLen];

// Written only by the Bluetooth task.
uint8_t rx[kMaxPackage];
size_t rxLen = 0;
bool rxBroken = false;

// Handed from the Bluetooth task to loop().
uint8_t pending[kMaxPackage];
size_t pendingLen = 0;
uint8_t pendingNonce[beaconsync::kNonceLen];
bool pendingReady = false;

volatile bool isConnected = false;
volatile bool connectionChanged = false;
volatile uint16_t connId = 0;
volatile uint32_t connectedAtMs = 0;

void setResultLocked(beaconsync::Status status, const uint8_t forNonce[beaconsync::kNonceLen]) {
  const uint8_t noFp[4] = {0, 0, 0, 0};
  beaconsync::buildResult(status, forNonce, 0, noFp, 0, nullptr, result);
}

class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer*, esp_ble_gatts_cb_param_t* param) override {
    connId = param->connect.conn_id;
    connectedAtMs = millis();
    blesetup::newNonce();
    portENTER_CRITICAL(&lock);
    rxLen = 0;
    rxBroken = false;
    if (!pendingReady) setResultLocked(beaconsync::Status::IDLE, nonce);
    portEXIT_CRITICAL(&lock);
    isConnected = true;
    connectionChanged = true;
  }
  void onDisconnect(BLEServer*, esp_ble_gatts_cb_param_t*) override {
    isConnected = false;
    connectionChanged = true;
  }
};

class InfoCallbacks : public BLECharacteristicCallbacks {
  void onRead(BLECharacteristic* c) override {
    beaconsync::InfoFields f{};
    if (hooks.fillInfo != nullptr) hooks.fillInfo(f);
    uint8_t n[beaconsync::kNonceLen];
    portENTER_CRITICAL(&lock);
    memcpy(n, nonce, sizeof n);
    portEXIT_CRITICAL(&lock);
    uint8_t out[beaconsync::kInfoLen];
    beaconsync::buildInfo(*identity, f, n, out);
    c->setValue(out, sizeof out);
  }
};

class ConfigCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* c) override {
    const std::string v = c->getValue();
    if (v.size() < 2) return;
    const uint8_t* d = reinterpret_cast<const uint8_t*>(v.data());
    const uint16_t offset = static_cast<uint16_t>((d[0] << 8) | d[1]);
    const size_t n = v.size() - 2;

    if (offset != kCommit) {
      if (offset == 0) {  // a new package starts
        rxLen = 0;
        rxBroken = false;
      }
      if (offset != rxLen || rxLen + n > kMaxPackage) {
        rxBroken = true;  // a piece is missing or repeated: the commit reports BAD_FORMAT
      } else {
        memcpy(rx + rxLen, d + 2, n);
        rxLen += n;
      }
      return;
    }

    portENTER_CRITICAL(&lock);
    if (!pendingReady) {
      pendingLen = rxBroken ? 0 : rxLen;
      memcpy(pending, rx, rxLen);
      memcpy(pendingNonce, nonce, sizeof pendingNonce);
      pendingReady = true;
      setResultLocked(beaconsync::Status::BUSY, nonce);
    }
    portEXIT_CRITICAL(&lock);
    rxLen = 0;
    rxBroken = false;
  }
};

class ResultCallbacks : public BLECharacteristicCallbacks {
  void onRead(BLECharacteristic* c) override {
    uint8_t out[beaconsync::kResultLen];
    portENTER_CRITICAL(&lock);
    memcpy(out, result, sizeof out);
    portEXIT_CRITICAL(&lock);
    c->setValue(out, sizeof out);
  }
};

}  // namespace

namespace blesetup {

void serviceUuidLE(uint8_t out[16]) {
  // "f77c5826-16a3-4147-9904-d58b2b9f0cdb" -> bytes in printed order, then reversed.
  uint8_t printed[16];
  size_t j = 0;
  for (const char* p = kServiceUuid; *p != '\0' && j < 16; p++) {
    if (*p == '-') continue;
    char pair[3] = {p[0], p[1], '\0'};
    printed[j++] = static_cast<uint8_t>(strtoul(pair, nullptr, 16));
    p++;
  }
  for (size_t i = 0; i < 16; i++) out[i] = printed[15 - i];
}

void begin(const beaconsync::Identity* id, Hooks h) {
  identity = id;
  hooks = h;
  newNonce();
  setResultLocked(beaconsync::Status::IDLE, nonce);

  server = BLEDevice::createServer();
  server->setCallbacks(new ServerCallbacks());
  BLEService* service = server->createService(BLEUUID(kServiceUuid));
  BLECharacteristic* info = service->createCharacteristic(BLEUUID(kInfoUuid), BLECharacteristic::PROPERTY_READ);
  BLECharacteristic* config = service->createCharacteristic(BLEUUID(kConfigUuid), BLECharacteristic::PROPERTY_WRITE);
  BLECharacteristic* res = service->createCharacteristic(BLEUUID(kResultUuid), BLECharacteristic::PROPERTY_READ);
  info->setCallbacks(new InfoCallbacks());
  config->setCallbacks(new ConfigCallbacks());
  res->setCallbacks(new ResultCallbacks());
  service->start();
}

bool connected() { return isConnected; }

bool takePackage(uint8_t* pkg, size_t maxLen, size_t* len, uint8_t forNonce[beaconsync::kNonceLen]) {
  bool ready = false;
  portENTER_CRITICAL(&lock);
  if (pendingReady) {
    *len = pendingLen <= maxLen ? pendingLen : 0;
    memcpy(pkg, pending, *len);
    memcpy(forNonce, pendingNonce, beaconsync::kNonceLen);
    pendingReady = false;
    ready = true;
  }
  portEXIT_CRITICAL(&lock);
  return ready;
}

void setResult(const uint8_t r[beaconsync::kResultLen]) {
  portENTER_CRITICAL(&lock);
  memcpy(result, r, beaconsync::kResultLen);
  portEXIT_CRITICAL(&lock);
}

void newNonce() {
  uint8_t n[beaconsync::kNonceLen];
  crypto::randomBytes(n, sizeof n);
  portENTER_CRITICAL(&lock);
  memcpy(nonce, n, sizeof n);
  portEXIT_CRITICAL(&lock);
}

bool poll(uint32_t nowMs) {
  if (isConnected && server != nullptr && nowMs - connectedAtMs > kMaxConnectionMs) {
    server->disconnect(connId);
    connectedAtMs = nowMs;  // ask once per window, not on every pass
  }
  if (!connectionChanged) return false;
  connectionChanged = false;
  return true;
}

}  // namespace blesetup
