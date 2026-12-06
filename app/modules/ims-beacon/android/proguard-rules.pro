# Applied to release builds of any app that uses this module (consumerProguardFiles).
# AltBeacon persists regions with Java serialization and starts its scan service by class name;
# renaming or stripping its classes breaks background detection.
-keep class org.altbeacon.** { *; }
-keep interface org.altbeacon.** { *; }
-dontwarn org.altbeacon.**
