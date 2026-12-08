#include "led.h"

#include <Arduino.h>

namespace {
int ledPin = -1;
led::Pattern pattern = led::Pattern::WAITING_FOR_TIME;
bool lastLevel = false;

bool levelAt(led::Pattern p, uint32_t nowMs) {
  switch (p) {
    case led::Pattern::NOT_PROVISIONED: {
      const uint32_t t = nowMs % 2000;
      return t < 100 || (t >= 250 && t < 350);
    }
    case led::Pattern::WAITING_FOR_TIME:
      return (nowMs % 500) < 250;
    case led::Pattern::ADVERTISING:
      return true;
    case led::Pattern::WIFI_DOWN:
      return (nowMs % 3000) < 80;
    case led::Pattern::RESET_HOLD:
      return (nowMs % 100) < 50;
  }
  return false;
}
}  // namespace

namespace led {

void begin(int pin) {
  ledPin = pin;
  if (ledPin >= 0) {
    pinMode(ledPin, OUTPUT);
    digitalWrite(ledPin, LOW);
  }
}

void set(Pattern p) { pattern = p; }

void update(uint32_t nowMs) {
  if (ledPin < 0) return;
  const bool level = levelAt(pattern, nowMs);
  if (level != lastLevel) {
    digitalWrite(ledPin, level ? HIGH : LOW);
    lastLevel = level;
  }
}

}  // namespace led
