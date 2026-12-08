#pragma once

#include <stddef.h>
#include <stdint.h>

// The standard security functions the beacon needs, from well-tested libraries. Never hand-written crypto.
// Thin wrapper so the code that uses them can be unit-tested on a PC.
// Device: mbedtls from the ESP32 SDK. Host tests: OpenSSL.
//
// IN SIMPLE WORDS
//   SHA-256 / HMAC-SHA256  the rotating code and fingerprints (rotating_code.cpp)
//   P-256 keys, ECDH, ECDSA, AES-GCM, HKDF  the Bluetooth sync (sync_protocol.cpp):
//     ECDH     two key pairs agree on a shared secret without sending it
//     ECDSA    check that the settings were signed by the server
//     AES-GCM  unlock the settings, and notice if a single bit was changed
//     HKDF     turn the shared secret into the keys AES-GCM and the reply MAC use
// A P-256 private key is 32 bytes; a public key is 65 bytes (04 || x || y). Signatures are 64 bytes (r || s).
namespace crypto {

// out receives 32 bytes. Returns false if the library call fails.
bool hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[32]);
bool sha256(const uint8_t* data, size_t len, uint8_t out[32]);

// RFC 5869 with SHA-256. outLen at most 255 * 32.
bool hkdfSha256(const uint8_t* salt, size_t saltLen, const uint8_t* ikm, size_t ikmLen, const uint8_t* info, size_t infoLen,
                uint8_t* out, size_t outLen);

// Cryptographically strong random bytes (the ESP32's hardware generator; Bluetooth is on, so it is truly random).
void randomBytes(uint8_t* out, size_t len);

// A new P-256 key pair.
bool p256Generate(uint8_t privateKey[32], uint8_t publicKey[65]);
// Shared secret (x coordinate) of our private key and the peer's public key. Rejects points not on the curve.
bool p256Ecdh(const uint8_t privateKey[32], const uint8_t peerPublicKey[65], uint8_t shared[32]);
// ECDSA P-256 over SHA-256(msg). True only for a valid signature.
bool p256VerifySha256(const uint8_t publicKey[65], const uint8_t* msg, size_t msgLen, const uint8_t signature[64]);

// AES-256-GCM with a 12-byte IV and 16-byte tag. Returns false (and out must be ignored) if anything was changed.
bool aes256GcmDecrypt(const uint8_t key[32], const uint8_t iv[12], const uint8_t* aad, size_t aadLen, const uint8_t* in,
                      size_t len, const uint8_t tag[16], uint8_t* out);

}  // namespace crypto
