#pragma once

#include <Arduino.h>

#include "rotating_code.h"

// Settings provisioned over USB serial and kept in NVS (Preferences namespace "beacon"). docs/03 §6.
struct BeaconConfig {
  String ssid;
  String pass;  // never printed
  String ntp;
  bool hasRoom = false;
  uint16_t room = 0;
  bool hasKey = false;
  uint8_t key[rc::kKeyLen] = {0};  // never printed
  uint8_t uuid[16] = {0};
  int8_t txPower = -6;
  int8_t measured = -59;

  bool readyToAdvertise() const { return hasRoom && hasKey; }
};

namespace config {

// Same default as the app (app.json -> extra.defaultBeaconUuid), so a fresh board and a fresh app match.
constexpr const char* kDefaultUuid = "5E14B56C-C1CC-4E39-AD27-7569A20C3348";
constexpr const char* kDefaultNtp = "pool.ntp.org";

void load(BeaconConfig& c);

// Each setter validates, saves to NVS and updates c. Returns nullptr on success, else an error message.
const char* setSsid(BeaconConfig& c, const String& v);
const char* setPass(BeaconConfig& c, const String& v);
const char* setNtp(BeaconConfig& c, const String& v);
const char* setRoom(BeaconConfig& c, const String& v);
const char* setKey(BeaconConfig& c, const String& v);
const char* setUuid(BeaconConfig& c, const String& v);
const char* setTxPower(BeaconConfig& c, const String& v);
const char* setMeasured(BeaconConfig& c, const String& v);

bool parseUuid(const char* s, uint8_t out[16]);
void formatUuid(const uint8_t in[16], char out[37]);

// Strict decimal parse into [min, max]. No sign unless min < 0, no spaces, no trailing junk.
bool parseInt(const String& s, long min, long max, long* out);

}  // namespace config
