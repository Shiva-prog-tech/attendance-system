#include "device_identity.h"

#include <Preferences.h>
#include <esp_mac.h>
#include <stdio.h>

#include "crypto.h"

namespace {
constexpr const char* kNamespace = "identity";  // separate from "beacon", so a factory reset keeps it
}

namespace identity {

bool load(beaconsync::Identity* id) {
  if (esp_efuse_mac_get_default(id->deviceId) != ESP_OK) return false;

  Preferences prefs;
  prefs.begin(kNamespace, false);
  const bool stored = prefs.isKey("priv") && prefs.isKey("pub") &&
                      prefs.getBytes("priv", id->privateKey, sizeof id->privateKey) == sizeof id->privateKey &&
                      prefs.getBytes("pub", id->publicKey, sizeof id->publicKey) == sizeof id->publicKey;
  bool ok = stored;
  if (!stored) {
    ok = crypto::p256Generate(id->privateKey, id->publicKey) &&
         prefs.putBytes("priv", id->privateKey, sizeof id->privateKey) == sizeof id->privateKey &&
         prefs.putBytes("pub", id->publicKey, sizeof id->publicKey) == sizeof id->publicKey;
  }
  prefs.end();
  return ok;
}

void name(const beaconsync::Identity& id, char out[9]) { snprintf(out, 9, "IMS-%02X%02X", id.deviceId[4], id.deviceId[5]); }

void idHex(const beaconsync::Identity& id, char out[13]) {
  snprintf(out, 13, "%02X%02X%02X%02X%02X%02X", id.deviceId[0], id.deviceId[1], id.deviceId[2], id.deviceId[3], id.deviceId[4],
           id.deviceId[5]);
}

}  // namespace identity
