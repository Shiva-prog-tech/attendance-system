#pragma once

#include <time.h>

// Optional battery clock module (DS3231, I2C address 0x68). docs/03 §5.
//
// IN SIMPLE WORDS
//   The ESP32 forgets the time when the power goes off, and without the time it cannot make codes. A DS3231 board
//   with a coin cell keeps counting through power cuts, so the beacon starts broadcasting again by itself.
//   Wiring: VCC -> 3V3, GND -> GND, SDA -> GPIO21, SCL -> GPIO22 (change with RTC_SDA_PIN / RTC_SCL_PIN).
//   Without the module everything still works; the beacon then waits for the next Sync after a power cut.
namespace rtc {

// Looks for the module. Returns true if it answers.
bool begin(int sdaPin, int sclPin);
bool present();
// False if absent, never set, or its battery ran out (the chip's "oscillator stopped" flag).
bool read(time_t* out);
bool write(time_t t);

}  // namespace rtc
