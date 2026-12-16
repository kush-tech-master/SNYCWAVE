plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

android {
    namespace = "com.syncwave.host"
    compileSdk = 36
    defaultConfig {
        applicationId = "com.syncwave.host"
        minSdk = 29 // AudioPlaybackCapture and the platform Opus encoder need Android 10
        targetSdk = 36
        versionCode = 1
        versionName = "1.0.0"
        // The relay the app talks to, baked in so nobody types a URL. Override at build time:
        //   gradle :app:assembleRelease -PsyncwaveRelay=https://your-relay.onrender.com
        val relay = (project.findProperty("syncwaveRelay") as String?) ?: "https://syncwave-relay.onrender.com"
        buildConfigField("String", "DEFAULT_RELAY_URL", "\"$relay\"")
        // the website: room QR codes encode <web>/room/CODE so a phone camera opens the site and this app reads the code
        val web = (project.findProperty("syncwaveWeb") as String?) ?: "https://synccwave.vercel.app"
        buildConfigField("String", "WEB_URL", "\"$web\"")
    }
    buildTypes {
        release {
            isMinifyEnabled = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"))
        }
    }
    buildFeatures { compose = true; buildConfig = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation(project(":protocol"))
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation(platform("androidx.compose:compose-bom:2024.11.00"))
    implementation("androidx.compose.material3:material3")
    implementation("androidx.compose.ui:ui")
    implementation("com.google.android.gms:play-services-code-scanner:16.1.0") // QR scanning with no camera permission
    implementation("com.google.zxing:core:3.5.3") // QR generation
}
