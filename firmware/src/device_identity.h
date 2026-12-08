#pragma once

#include "sync_protocol.h"

// Who this board is, for the Bluetooth sync (docs/03 §6).
//
// IN SIMPLE WORDS
//   Device ID = the ESP32's factory MAC address (12 hex characters, printed on nothing, unique per chip).
//   Name      = "IMS-" + its last 4 characters, e.g. IMS-7F3A. This is what the dashboard's Bluetooth list shows,
//               so write it on a sticker on the beacon when you mount it.
//   Key pair  = made on the very first boot and kept in flash. The private half never leaves the board; the
//               server uses the public half to lock settings so only this board can open them.
//   A factory reset (BOOT button 10 s) keeps the identity and forgets everything else.
namespace identity {

// Loads the key pair, making one on the very first boot. Returns false only if that fails.
bool load(beaconsync::Identity* id);

void name(const beaconsync::Identity& id, char out[9]);       // "IMS-7F3A"
void idHex(const beaconsync::Identity& id, char out[13]);     // "A1B2C3D47F3A"

}  // namespace identity
