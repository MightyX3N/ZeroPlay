plugins {
    id("com.android.application")
    // The Flutter Gradle Plugin must be applied after the Android and Kotlin Gradle plugins.
    id("dev.flutter.flutter-gradle-plugin")
}

android {
    namespace = "dk.zeroplay.app"
    compileSdk = flutter.compileSdkVersion
    ndkVersion = flutter.ndkVersion

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    defaultConfig {
        // TODO: Specify your own unique Application ID (https://developer.android.com/studio/build/application-id.html).
        applicationId = "dk.zeroplay.app"
        // You can update the following values to match your application needs.
        // For more information, see: https://flutter.dev/to/review-gradle-config.
        minSdk = flutter.minSdkVersion
        targetSdk = flutter.targetSdkVersion
        // Uses the version code from pubspec.yaml. When using split APKs, 1000 * ABI_VERSION
        // is added automatically by Flutter. (https://developer.android.com/studio/build/configure-apk-splits#configure-APK-versions)
        // You can force using the value of versionCode by specifying the `-P force-version-code-ignoring-abi=true`
        // flag during build.
        versionCode = flutter.versionCode
        versionName = flutter.versionName
    }

    // Release builds are signed with ZEROPLAY_KEYSTORE (a path) or android/zeroplay.keystore; GitHub's
    // release job writes it from the one repository secret ZEROPLAY_KEYSTORE_B64 (as Korie does).
    signingConfigs {
        create("zeroplay") {
            storeFile = file(System.getenv("ZEROPLAY_KEYSTORE") ?: "../zeroplay.keystore")
            storePassword = System.getenv("ZEROPLAY_KEYSTORE_PASS") ?: "android"
            keyAlias = System.getenv("ZEROPLAY_KEY_ALIAS") ?: "zeroplay"
            keyPassword = System.getenv("ZEROPLAY_KEY_PASS") ?: "android"
        }
    }

    buildTypes {
        release {
            signingConfig = if (file(System.getenv("ZEROPLAY_KEYSTORE") ?: "../zeroplay.keystore").exists())
                signingConfigs.getByName("zeroplay") else signingConfigs.getByName("debug")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget = org.jetbrains.kotlin.gradle.dsl.JvmTarget.JVM_17
    }
}

flutter {
    source = "../.."
}

dependencies {
    // The WebSocket for the picture and sound (Apache 2.0).
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
}
