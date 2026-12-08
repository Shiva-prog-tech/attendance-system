#include "advertiser.h"

#include <BLEAdvertising.h>
#include <BLEDevice.h>
#include <esp_bt.h>
#include <string.h>

#include <string>

#include "ibeacon_frame.h"

namespace {

BLEAdvertising* adv = nullptr;
bool running = false;
std::string scanResponse;  // name + sync service: what the dashboard's Bluetooth list reads
std::string setupFrame;    // flags + sync service + name: the whole "needs a sync" message (31 bytes)

esp_power_level_t powerLevel(int8_t dBm) {
  switch (dBm) {
    case -12: return ESP_PWR_LVL_N12;
    case -9: return ESP_PWR_LVL_N9;
    case -6: return ESP_PWR_LVL_N6;
    case -3: return ESP_PWR_LVL_N3;
    case 0: return ESP_PWR_LVL_N0;
    case 3: return ESP_PWR_LVL_P3;
    case 6: return ESP_PWR_LVL_P6;
    case 9: return ESP_PWR_LVL_P9;
    default: return ESP_PWR_LVL_N6;
  }
}

// One advertising field: [length][type][data].
std::string field(uint8_t type, const uint8_t* data, size_t n) {
  std::string f;
  f.push_back(static_cast<char>(n + 1));
  f.push_back(static_cast<char>(type));
  f.append(reinterpret_cast<const char*>(data), n);
  return f;
}

void startWith(const std::string& frame, bool connectable) {
  if (adv == nullptr) return;
  if (running) adv->stop();
  BLEAdvertisementData data;
  data.addData(frame);
  adv->setAdvertisementData(data);
  BLEAdvertisementData response;
  response.addData(scanResponse);
  adv->setScanResponseData(response);
  // Connectable (ADV_IND) answers scan requests with the name; non-connectable (ADV_NONCONN_IND) only broadcasts.
  adv->setAdvertisementType(connectable ? ADV_TYPE_IND : ADV_TYPE_NONCONN_IND);
  adv->start();
  running = true;
}

}  // namespace

namespace advertiser {

void begin(const char* name, const uint8_t serviceUuidLE[16]) {
  BLEDevice::init(name);
  adv = BLEDevice::getAdvertising();
  adv->setMinInterval(0xA0);  // 0xA0 * 0.625 ms = 100 ms
  adv->setMaxInterval(0xA0);

  const uint8_t flags = 0x06;  // LE General Discoverable, BR/EDR not supported
  const std::string nameField = field(0x09, reinterpret_cast<const uint8_t*>(name), strlen(name));  // complete local name
  const std::string serviceField = field(0x07, serviceUuidLE, 16);  // complete list of 128-bit service UUIDs
  scanResponse = nameField + serviceField;                          // 10 + 18 = 28 bytes (limit 31)
  setupFrame = field(0x01, &flags, 1) + serviceField + nameField;   // 3 + 18 + 10 = 31 bytes
}

void setTxPower(int8_t dBm) { esp_ble_tx_power_set(ESP_BLE_PWR_TYPE_ADV, powerLevel(dBm)); }

void advertiseBeacon(const uint8_t uuid[16], uint16_t major, uint16_t minor, int8_t measuredPower, bool connectable) {
  uint8_t frame[ibeacon::kFrameLen];
  ibeacon::buildFrame(uuid, major, minor, measuredPower, frame);  // the 30-byte message phones hear
  startWith(std::string(reinterpret_cast<const char*>(frame), sizeof frame), connectable);
}

void advertiseSetup(bool connectable) {
  if (!connectable) {
    stop();
    return;
  }
  startWith(setupFrame, true);
}

void stop() {
  if (adv != nullptr && running) adv->stop();
  running = false;
}

bool isAdvertising() { return running; }

}  // namespace advertiser
