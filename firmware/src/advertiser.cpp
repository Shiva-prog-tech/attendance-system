#include "advertiser.h"

#include <BLEAdvertising.h>
#include <BLEDevice.h>
#include <esp_bt.h>

#include <string>

#include "ibeacon_frame.h"

namespace {

BLEAdvertising* adv = nullptr;
bool running = false;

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

}  // namespace

namespace advertiser {

// Switch on Bluetooth and choose how to broadcast: nobody can connect, one message every 100 ms.
void begin() {
  BLEDevice::init("");
  adv = BLEDevice::getAdvertising();
  adv->setAdvertisementType(ADV_TYPE_NONCONN_IND);  // broadcast only: phones listen, they cannot connect
  adv->setMinInterval(0xA0);  // 0xA0 * 0.625 ms = 100 ms
  adv->setMaxInterval(0xA0);
  adv->setScanResponse(false);
}

void setTxPower(int8_t dBm) { esp_ble_tx_power_set(ESP_BLE_PWR_TYPE_ADV, powerLevel(dBm)); }

// Put a new message on the air (called at start and every 30 seconds with the new code).
void advertise(const uint8_t uuid[16], uint16_t major, uint16_t minor, int8_t measuredPower) {
  if (adv == nullptr) return;
  uint8_t frame[ibeacon::kFrameLen];
  ibeacon::buildFrame(uuid, major, minor, measuredPower, frame);   // 1. build the 30-byte message

  BLEAdvertisementData data;
  data.addData(std::string(reinterpret_cast<const char*>(frame), sizeof frame));
  if (running) adv->stop();                                         // 2. stop the old message
  adv->setAdvertisementData(data);                                  // 3. load the new one
  adv->start();                                                     // 4. broadcast it every 100 ms
  running = true;
}

void stop() {
  if (adv != nullptr && running) adv->stop();
  running = false;
}

bool isAdvertising() { return running; }

}  // namespace advertiser
