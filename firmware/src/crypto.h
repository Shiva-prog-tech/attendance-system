#pragma once

#include <stddef.h>
#include <stdint.h>

// Thin wrapper so the rotating code can be unit-tested on a PC.
// Device: mbedtls from the ESP32 SDK. Host tests: OpenSSL. Never a hand-written HMAC.
namespace crypto {

// out receives 32 bytes. Returns false if the library call fails.
bool hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[32]);
bool sha256(const uint8_t* data, size_t len, uint8_t out[32]);

}  // namespace crypto
