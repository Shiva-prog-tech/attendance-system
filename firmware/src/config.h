#pragma once

#include <Arduino.h>

#include "rotating_code.h"

// Settings provisioned over USB serial and kept in NVS (Preferences namespace "beacon"). docs/03 §6.
//
// IN SIMPLE WORDS
//   NVS is a small "settings" area of the flash chip, separate from the program. Settings saved there survive
//   power off and restarts. Flashing the merged .bin at address 0x0 wipes this area too, so run
//   provision-beacon.ps1 again after every flash.
struct BeaconConfig {
  String ssid;                     // Wi-Fi name (2.4 GHz), used only to get the time
  String pass;  // never printed
  String ntp;                      // internet time server, default pool.ntp.org
  bool hasRoom = false;
  uint16_t room = 0;               // room / gate number; the phone sees it as the iBeacon "major"
  bool hasKey = false;
  uint8_t key[rc::kKeyLen] = {0};  // never printed
  uint8_t uuid[16] = {0};          // campus ID; the app listens only for this UUID
  int8_t txPower = -6;             // radio strength in dBm: higher reaches further
  int8_t measured = -59;           // expected signal strength at 1 m, lets phones estimate distance


  // The beacon may broadcast only when it knows its room and its secret key.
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
