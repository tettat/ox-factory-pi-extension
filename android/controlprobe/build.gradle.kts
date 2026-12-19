plugins { id("com.android.application") }
android {
    namespace = "cn.oxfactory.controlprobe"
    compileSdk = 35
    defaultConfig {
        applicationId = "cn.oxfactory.controlprobe"
        minSdk = 26
        targetSdk = 35
        versionCode = 1
        versionName = "local-probe-1"
    }
    buildFeatures { aidl = true }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}
dependencies {
    implementation("dev.rikka.shizuku:api:13.1.5")
    implementation("dev.rikka.shizuku:provider:13.1.5")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
}
