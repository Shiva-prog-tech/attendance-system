#include "crypto.h"

#include <string.h>

#if defined(ESP_PLATFORM) || defined(ARDUINO_ARCH_ESP32)

#include <esp_random.h>

#include "mbedtls/ecdh.h"
#include "mbedtls/ecdsa.h"
#include "mbedtls/ecp.h"
#include "mbedtls/gcm.h"
#include "mbedtls/md.h"

namespace {

int hardwareRandom(void*, unsigned char* out, size_t len) {
  esp_fill_random(out, len);
  return 0;
}

// Owns the mbedtls objects every P-256 operation needs, so each function frees them on every path.
struct P256 {
  mbedtls_ecp_group grp;
  mbedtls_ecp_point q;
  mbedtls_mpi d, a, b;
  P256() {
    mbedtls_ecp_group_init(&grp);
    mbedtls_ecp_point_init(&q);
    mbedtls_mpi_init(&d);
    mbedtls_mpi_init(&a);
    mbedtls_mpi_init(&b);
  }
  ~P256() {
    mbedtls_ecp_group_free(&grp);
    mbedtls_ecp_point_free(&q);
    mbedtls_mpi_free(&d);
    mbedtls_mpi_free(&a);
    mbedtls_mpi_free(&b);
  }
  bool load() { return mbedtls_ecp_group_load(&grp, MBEDTLS_ECP_DP_SECP256R1) == 0; }
  bool readPublic(const uint8_t pub[65]) {
    return mbedtls_ecp_point_read_binary(&grp, &q, pub, 65) == 0 && mbedtls_ecp_check_pubkey(&grp, &q) == 0;
  }
};

}  // namespace

namespace crypto {

bool hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[32]) {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info != nullptr && mbedtls_md_hmac(info, key, keyLen, msg, msgLen, out) == 0;
}

bool sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
  const mbedtls_md_info_t* info = mbedtls_md_info_from_type(MBEDTLS_MD_SHA256);
  return info != nullptr && mbedtls_md(info, data, len, out) == 0;
}

void randomBytes(uint8_t* out, size_t len) { esp_fill_random(out, len); }

bool p256Generate(uint8_t privateKey[32], uint8_t publicKey[65]) {
  P256 k;
  size_t olen = 0;
  return k.load() && mbedtls_ecp_gen_keypair(&k.grp, &k.d, &k.q, hardwareRandom, nullptr) == 0 &&
         mbedtls_mpi_write_binary(&k.d, privateKey, 32) == 0 &&
         mbedtls_ecp_point_write_binary(&k.grp, &k.q, MBEDTLS_ECP_PF_UNCOMPRESSED, &olen, publicKey, 65) == 0 &&
         olen == 65;
}

bool p256Ecdh(const uint8_t privateKey[32], const uint8_t peerPublicKey[65], uint8_t shared[32]) {
  P256 k;  // a = shared secret
  return k.load() && k.readPublic(peerPublicKey) && mbedtls_mpi_read_binary(&k.d, privateKey, 32) == 0 &&
         mbedtls_ecdh_compute_shared(&k.grp, &k.a, &k.q, &k.d, hardwareRandom, nullptr) == 0 &&
         mbedtls_mpi_write_binary(&k.a, shared, 32) == 0;
}

bool p256VerifySha256(const uint8_t publicKey[65], const uint8_t* msg, size_t msgLen, const uint8_t signature[64]) {
  uint8_t hash[32];
  if (!sha256(msg, msgLen, hash)) return false;
  P256 k;  // a = r, b = s
  return k.load() && k.readPublic(publicKey) && mbedtls_mpi_read_binary(&k.a, signature, 32) == 0 &&
         mbedtls_mpi_read_binary(&k.b, signature + 32, 32) == 0 &&
         mbedtls_ecdsa_verify(&k.grp, hash, sizeof hash, &k.q, &k.a, &k.b) == 0;
}

bool aes256GcmDecrypt(const uint8_t key[32], const uint8_t iv[12], const uint8_t* aad, size_t aadLen, const uint8_t* in,
                      size_t len, const uint8_t tag[16], uint8_t* out) {
  mbedtls_gcm_context gcm;
  mbedtls_gcm_init(&gcm);
  const bool ok = mbedtls_gcm_setkey(&gcm, MBEDTLS_CIPHER_ID_AES, key, 256) == 0 &&
                  mbedtls_gcm_auth_decrypt(&gcm, len, iv, 12, aad, aadLen, tag, 16, in, out) == 0;
  mbedtls_gcm_free(&gcm);
  return ok;
}

}  // namespace crypto

#else  // host unit tests: OpenSSL 3 (the EC_KEY calls are deprecated there but still present)

#define OPENSSL_SUPPRESS_DEPRECATED
#include <openssl/bn.h>
#include <openssl/ec.h>
#include <openssl/ecdsa.h>
#include <openssl/evp.h>
#include <openssl/hmac.h>
#include <openssl/obj_mac.h>
#include <openssl/rand.h>

namespace crypto {

bool hmacSha256(const uint8_t* key, size_t keyLen, const uint8_t* msg, size_t msgLen, uint8_t out[32]) {
  unsigned int len = 0;
  return HMAC(EVP_sha256(), key, static_cast<int>(keyLen), msg, msgLen, out, &len) != nullptr && len == 32;
}

bool sha256(const uint8_t* data, size_t len, uint8_t out[32]) {
  unsigned int outLen = 0;
  return EVP_Digest(data, len, out, &outLen, EVP_sha256(), nullptr) == 1 && outLen == 32;
}

void randomBytes(uint8_t* out, size_t len) { RAND_bytes(out, static_cast<int>(len)); }

bool p256Generate(uint8_t privateKey[32], uint8_t publicKey[65]) {
  EC_KEY* k = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  const bool ok = k != nullptr && EC_KEY_generate_key(k) == 1 &&
                  BN_bn2binpad(EC_KEY_get0_private_key(k), privateKey, 32) == 32 &&
                  EC_POINT_point2oct(EC_KEY_get0_group(k), EC_KEY_get0_public_key(k), POINT_CONVERSION_UNCOMPRESSED,
                                     publicKey, 65, nullptr) == 65;
  EC_KEY_free(k);
  return ok;
}

bool p256Ecdh(const uint8_t privateKey[32], const uint8_t peerPublicKey[65], uint8_t shared[32]) {
  EC_GROUP* g = EC_GROUP_new_by_curve_name(NID_X9_62_prime256v1);
  EC_POINT* peer = g ? EC_POINT_new(g) : nullptr;
  EC_POINT* r = g ? EC_POINT_new(g) : nullptr;
  BIGNUM* d = BN_bin2bn(privateKey, 32, nullptr);
  BIGNUM* x = BN_new();
  const bool ok = g && peer && r && d && x && EC_POINT_oct2point(g, peer, peerPublicKey, 65, nullptr) == 1 &&
                  EC_POINT_is_on_curve(g, peer, nullptr) == 1 && EC_POINT_mul(g, r, nullptr, peer, d, nullptr) == 1 &&
                  EC_POINT_get_affine_coordinates(g, r, x, nullptr, nullptr) == 1 && BN_bn2binpad(x, shared, 32) == 32;
  BN_free(x);
  BN_clear_free(d);
  EC_POINT_free(r);
  EC_POINT_free(peer);
  EC_GROUP_free(g);
  return ok;
}

bool p256VerifySha256(const uint8_t publicKey[65], const uint8_t* msg, size_t msgLen, const uint8_t signature[64]) {
  uint8_t hash[32];
  if (!sha256(msg, msgLen, hash)) return false;
  EC_KEY* k = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  EC_POINT* q = k ? EC_POINT_new(EC_KEY_get0_group(k)) : nullptr;
  ECDSA_SIG* sig = ECDSA_SIG_new();
  BIGNUM* r = BN_bin2bn(signature, 32, nullptr);
  BIGNUM* s = BN_bin2bn(signature + 32, 32, nullptr);
  bool ok = k && q && sig && r && s && ECDSA_SIG_set0(sig, r, s) == 1;
  if (ok) {
    r = s = nullptr;  // now owned by sig
    ok = EC_POINT_oct2point(EC_KEY_get0_group(k), q, publicKey, 65, nullptr) == 1 && EC_KEY_set_public_key(k, q) == 1 &&
         ECDSA_do_verify(hash, sizeof hash, sig, k) == 1;
  }
  BN_free(r);
  BN_free(s);
  ECDSA_SIG_free(sig);
  EC_POINT_free(q);
  EC_KEY_free(k);
  return ok;
}

bool aes256GcmDecrypt(const uint8_t key[32], const uint8_t iv[12], const uint8_t* aad, size_t aadLen, const uint8_t* in,
                      size_t len, const uint8_t tag[16], uint8_t* out) {
  EVP_CIPHER_CTX* ctx = EVP_CIPHER_CTX_new();
  int outLen = 0;
  int finalLen = 0;
  const bool ok = ctx != nullptr && EVP_DecryptInit_ex(ctx, EVP_aes_256_gcm(), nullptr, nullptr, nullptr) == 1 &&
                  EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_IVLEN, 12, nullptr) == 1 &&
                  EVP_DecryptInit_ex(ctx, nullptr, nullptr, key, iv) == 1 &&
                  EVP_DecryptUpdate(ctx, nullptr, &outLen, aad, static_cast<int>(aadLen)) == 1 &&
                  EVP_DecryptUpdate(ctx, out, &outLen, in, static_cast<int>(len)) == 1 &&
                  EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_GCM_SET_TAG, 16, const_cast<uint8_t*>(tag)) == 1 &&
                  EVP_DecryptFinal_ex(ctx, out + outLen, &finalLen) == 1;
  EVP_CIPHER_CTX_free(ctx);
  return ok;
}

}  // namespace crypto

#endif

// --- the same on both: HKDF built from HMAC (mbedtls in this SDK is built without its HKDF module) ---------
namespace crypto {

bool hkdfSha256(const uint8_t* salt, size_t saltLen, const uint8_t* ikm, size_t ikmLen, const uint8_t* info, size_t infoLen,
                uint8_t* out, size_t outLen) {
  constexpr size_t kMaxInfo = 64;
  if (outLen > 255 * 32 || infoLen > kMaxInfo) return false;
  uint8_t prk[32];
  if (!hmacSha256(salt, saltLen, ikm, ikmLen, prk)) return false;  // extract
  uint8_t block[32 + kMaxInfo + 1];
  uint8_t t[32];
  size_t tLen = 0;
  size_t done = 0;
  for (uint8_t i = 1; done < outLen; i++) {  // expand: T(i) = HMAC(PRK, T(i-1) || info || i)
    memcpy(block, t, tLen);
    memcpy(block + tLen, info, infoLen);
    block[tLen + infoLen] = i;
    if (!hmacSha256(prk, sizeof prk, block, tLen + infoLen + 1, t)) return false;
    tLen = sizeof t;
    const size_t n = outLen - done < 32 ? outLen - done : 32;
    memcpy(out + done, t, n);
    done += n;
  }
  memset(prk, 0, sizeof prk);
  memset(t, 0, sizeof t);
  return true;
}

}  // namespace crypto
