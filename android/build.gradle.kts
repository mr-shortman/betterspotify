buildscript {
    dependencies {
        // The Android plugin brings an older Kotlin; the serialization plugin has to match the compiler.
        classpath(libs.kotlin.gradle)
    }
}

plugins {
    alias(libs.plugins.android.application) apply false
    alias(libs.plugins.kotlin.serialization) apply false
    alias(libs.plugins.kotlin.compose) apply false
}
