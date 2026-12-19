# Ox Factory for Android

Native Kotlin / Jetpack Compose client. This checkout contains 0.1.43-beta (version code 44) source, not a signed release.

Requires JDK 17, Android SDK 35, and the included Gradle wrapper. Set ANDROID_HOME, then on Windows:

    powershell -ExecutionPolicy Bypass -File tools/prepare-voice-model.ps1
    .\gradlew.bat :app:assembleDebug :app:testDebugUnitTest

The download script verifies the public offline voice model before it is included. Signing keys, the local SDK configuration, runtime data, and APKs are not checked in.

Enter your own HTTPS Hub URL in the app. The example 192.168.50.10 address is an example, not a deployed Hub. For a private downstream build that explicitly permits cleartext LAN HTTP, set the same allowed host in HubModels.kt and both network security configs. Do not enable unrestricted cleartext networking.

Device acceptance is on designated USB hardware only. Compilation and JVM tests are not device acceptance. Do not run an Android emulator for this project.
