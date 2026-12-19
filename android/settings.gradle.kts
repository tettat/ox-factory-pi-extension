pluginManagement {
    repositories { google(); mavenCentral(); gradlePluginPortal() }
    resolutionStrategy {
        eachPlugin {
            if (requested.id.id in listOf("com.android.application", "com.android.library")) useModule("com.android.tools.build:gradle:${requested.version}")
            if (requested.id.id == "org.jetbrains.kotlin.android") useModule("org.jetbrains.kotlin:kotlin-gradle-plugin:${requested.version}")
            if (requested.id.id == "org.jetbrains.kotlin.plugin.compose") useModule("org.jetbrains.kotlin:compose-compiler-gradle-plugin:${requested.version}")
        }
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories { google(); mavenCentral() }
}
rootProject.name = "OxMobileDesignPreview"
include(":app")
// Isolated, non-distributed UI driver; never a dependency of the shipped app.
include(":qa")
// Standalone, local-only Shizuku feasibility probe; never shipped in :app.
include(":controlprobe")
include(":phonecontrol")
