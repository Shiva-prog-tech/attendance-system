#include "config.h"

#include <Preferences.h>

namespace {

constexpr const char* kNamespace = "beacon";
Preferences prefs;

void openRw() { prefs.begin(kNamespace, false); }

bool isValidHostname(const String& h) {
  if (h.length() == 0 || h.length() > 253) return false;
  for (size_t i = 0; i < h.length(); i++) {
    const char ch = h[i];
    if (!(isalnum(static_cast<unsigned char>(ch)) || ch == '.' || ch == '-')) return false;
  }
  return true;
}

bool isValidTxPower(long dBm) {
  return dBm == -12 || dBm == -9 || dBm == -6 || dBm == -3 || dBm == 0 || dBm == 3 || dBm == 6 || dBm == 9;
}

}  // namespace

namespace config {

// Preferences logs an error for every missing key; on a fresh board most keys are missing.
String getStr(const char* key, const char* fallback) {
  return prefs.isKey(key) ? prefs.getString(key, fallback) : String(fallback);
}

// Called once at start-up. Reads every setting from flash; anything missing or invalid gets its default,
// and a missing room or key leaves the beacon in NOT_PROVISIONED (silent) until it is set.
void load(BeaconConfig& c) {
  openRw();  // read-write so the namespace is created on first boot
  c.ssid = getStr("ssid", "");
  c.pass = getStr("pass", "");
  c.ntp = getStr("ntp", kDefaultNtp);
  const int32_t room = prefs.isKey("room") ? prefs.getInt("room", -1) : -1;
  c.hasRoom = room >= 0 && room <= 65535;
  c.room = c.hasRoom ? static_cast<uint16_t>(room) : 0;
  c.hasKey = prefs.isKey("key") && prefs.getBytesLength("key") == rc::kKeyLen &&
             prefs.getBytes("key", c.key, rc::kKeyLen) == rc::kKeyLen;
  String uuid = getStr("uuid", kDefaultUuid);
  if (!parseUuid(uuid.c_str(), c.uuid)) parseUuid(kDefaultUuid, c.uuid);
  const int8_t tx = prefs.isKey("txpower") ? prefs.getChar("txpower", -6) : -6;
  c.txPower = isValidTxPower(tx) ? tx : -6;
  const int8_t measured = prefs.isKey("measured") ? prefs.getChar("measured", -59) : -59;
  c.measured = (measured >= -100 && measured <= 0) ? measured : -59;
  c.claimed = prefs.isKey("srvkey") && prefs.getBytesLength("srvkey") == beaconsync::kPublicKeyLen &&
              prefs.getBytes("srvkey", c.serverKey, beaconsync::kPublicKeyLen) == beaconsync::kPublicKeyLen;
  prefs.end();
}

// The setters below all follow the same 3 steps:
//   1. check the value (wrong value -> return an error message, nothing is saved)
//   2. save it to flash
//   3. update the running copy c, so the change takes effect without a restart (Wi-Fi changes need "reboot")
const char* setSsid(BeaconConfig& c, const String& v) {
  if (v.length() < 1 || v.length() > 32) return "ssid must be 1-32 bytes";
  openRw();
  prefs.putString("ssid", v);
  prefs.end();
  c.ssid = v;
  return nullptr;
}

const char* setPass(BeaconConfig& c, const String& v) {
  if (v.length() < 8 || v.length() > 63) return "password must be 8-63 characters (WPA2-PSK)";
  openRw();
  prefs.putString("pass", v);
  prefs.end();
  c.pass = v;
  return nullptr;
}

const char* setNtp(BeaconConfig& c, const String& v) {
  if (!isValidHostname(v)) return "ntp must be a hostname, e.g. pool.ntp.org";
  openRw();
  prefs.putString("ntp", v);
  prefs.end();
  c.ntp = v;
  return nullptr;
}

const char* setRoom(BeaconConfig& c, const String& v) {
  long room = 0;
  if (!parseInt(v, 0, 65535, &room)) return "room must be a whole number 0-65535";
  openRw();
  prefs.putInt("room", static_cast<int32_t>(room));
  prefs.end();
  c.room = static_cast<uint16_t>(room);
  c.hasRoom = true;
  return nullptr;
}

const char* setKey(BeaconConfig& c, const String& v) {
  uint8_t key[rc::kKeyLen];
  if (!rc::parseKeyHex(v.c_str(), key)) return "key must be exactly 64 hex characters";
  openRw();
  prefs.putBytes("key", key, rc::kKeyLen);
  prefs.end();
  memcpy(c.key, key, rc::kKeyLen);
  memset(key, 0, sizeof key);
  c.hasKey = true;
  return nullptr;
}

const char* setUuid(BeaconConfig& c, const String& v) {
  uint8_t uuid[16];
  if (!parseUuid(v.c_str(), uuid)) return "uuid must look like 5E14B56C-C1CC-4E39-AD27-7569A20C3348";
  char canonical[37];
  formatUuid(uuid, canonical);
  openRw();
  prefs.putString("uuid", canonical);
  prefs.end();
  memcpy(c.uuid, uuid, 16);
  return nullptr;
}

const char* setTxPower(BeaconConfig& c, const String& v) {
  long dBm = 0;
  if (!parseInt(v, -12, 9, &dBm) || !isValidTxPower(dBm)) return "txpower must be one of -12 -9 -6 -3 0 3 6 9";
  openRw();
  prefs.putChar("txpower", static_cast<int8_t>(dBm));
  prefs.end();
  c.txPower = static_cast<int8_t>(dBm);
  return nullptr;
}

const char* setMeasured(BeaconConfig& c, const String& v) {
  long measured = 0;
  if (!parseInt(v, -100, 0, &measured)) return "measured must be a whole number -100..0";
  openRw();
  prefs.putChar("measured", static_cast<int8_t>(measured));
  prefs.end();
  c.measured = static_cast<int8_t>(measured);
  return nullptr;
}

bool applySync(BeaconConfig& c, const beaconsync::Settings& s, const uint8_t serverKey[beaconsync::kPublicKeyLen]) {
  char uuid[37];
  formatUuid(s.uuid, uuid);
  openRw();
  bool ok = prefs.putInt("room", static_cast<int32_t>(s.room)) > 0 &&
            prefs.putBytes("key", s.key, rc::kKeyLen) == rc::kKeyLen && prefs.putString("uuid", uuid) > 0 &&
            prefs.putChar("txpower", s.txPower) > 0 && prefs.putChar("measured", s.measured) > 0;
  if (ok && !c.claimed) ok = prefs.putBytes("srvkey", serverKey, beaconsync::kPublicKeyLen) == beaconsync::kPublicKeyLen;
  prefs.end();
  if (!ok) return false;
  c.room = s.room;
  c.hasRoom = true;
  memcpy(c.key, s.key, rc::kKeyLen);
  c.hasKey = true;
  memcpy(c.uuid, s.uuid, sizeof c.uuid);
  c.txPower = s.txPower;
  c.measured = s.measured;
  if (!c.claimed) {
    memcpy(c.serverKey, serverKey, beaconsync::kPublicKeyLen);
    c.claimed = true;
  }
  return true;
}

void factoryReset() {
  openRw();
  prefs.clear();
  prefs.end();
}

bool parseUuid(const char* s, uint8_t out[16]) {
  // Canonical 8-4-4-4-12, either case.
  if (s == nullptr || strlen(s) != 36) return false;
  uint8_t tmp[16];
  size_t byte = 0;
  for (size_t i = 0; i < 36;) {
    if (i == 8 || i == 13 || i == 18 || i == 23) {
      if (s[i] != '-') return false;
      i++;
      continue;
    }
    char pair[3] = {s[i], s[i + 1], '\0'};
    if (!isxdigit(static_cast<unsigned char>(pair[0])) || !isxdigit(static_cast<unsigned char>(pair[1]))) return false;
    tmp[byte++] = static_cast<uint8_t>(strtoul(pair, nullptr, 16));
    i += 2;
  }
  if (byte != 16) return false;
  memcpy(out, tmp, 16);
  return true;
}

void formatUuid(const uint8_t in[16], char out[37]) {
  snprintf(out, 37, "%02X%02X%02X%02X-%02X%02X-%02X%02X-%02X%02X-%02X%02X%02X%02X%02X%02X", in[0], in[1], in[2], in[3],
           in[4], in[5], in[6], in[7], in[8], in[9], in[10], in[11], in[12], in[13], in[14], in[15]);
}

bool parseInt(const String& s, long min, long max, long* out) {
  const char* p = s.c_str();
  if (*p == '\0') return false;
  if (*p == '-' && min >= 0) return false;
  if (*p == '+') return false;
  char* end = nullptr;
  errno = 0;
  const long v = strtol(p, &end, 10);
  if (errno != 0 || end == p || *end != '\0' || v < min || v > max) return false;
  *out = v;
  return true;
}

}  // namespace config
