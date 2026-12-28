# JARVIS – Living Phone (Android)

Native Android companion app for Nothing Phone 1. This is a separate app under `android/`; the existing desktop/web JARVIS project remains unchanged.

## Current milestone (0.1.0)
- Native Kotlin + Jetpack Compose interface.
- Animated cyan eyes with idle movement and blink.
- Explicit tap-to-talk Czech speech recognition via Android.
- Czech text-to-speech via Android TTS.
- Local conversation history and basic settings.
- Offline fallback replies for a few simple intents.
- No always-on microphone or background wake word.

## Build a debug APK
Requirements: JDK 17, Android SDK 35, Gradle 8.9.
From this directory run:
```bash
gradle assembleDebug
```
APK: `app/build/outputs/apk/debug/app-debug.apk`

## Install
Enable USB debugging and run:
```bash
adb install -r app/build/outputs/apk/debug/app-debug.apk
```
Or copy the APK to the phone and open it.

## GitHub Actions
Every push affecting `android/**` runs the Android build workflow. Download `JARVIS-debug-apk` from the successful workflow run's Artifacts section.

## Notes
- Speech recognition availability/offline capability depends on the Android speech service installed on the device.
- TTS uses an installed Czech voice when available.
- AI provider integration is not included in this initial offline milestone; no paid API or subscription is required for the implemented features.
- Microphone access is only requested after tapping the microphone button.
