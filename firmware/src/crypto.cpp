#include "crypto.h"

#if defined(ESP_PLATFORM) || defined(ARDUINO_ARCH_ESP32)

#include "mbedtls/md.h"

namespace crypto {

bool hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[32]) {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info != nullptr && mbedtls_md_hmac(info, key, keyLen, msg, msgLen, out) == 0;
}

bool sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info != nullptr && mbedtls_md(info, data, len, out) == 0;
}

}  // namespace crypto

#else  // host unit tests

#include <openssl/evp.h>
#include <openssl/hmac.h>

namespace crypto {

bool hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[32]) {
  unsigned int len = 0;
  return HMAC(EVP_sha256(), key, static_cast<int>(keyLen), msg, msgLen, out, &len) != nullptr && len == 32;
}

bool sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
  unsigned int outLen = 0;
  return EVP_Digest(data, len, out, &outLen, EVP_sha256(), nullptr) == 1 && outLen == 32;
}

}  // namespace crypto

#endif
