# JLaTeXMath resolves some TeX commands/fonts reflectively.
-keep class org.scilab.forge.jlatexmath.** { *; }
-keep class ru.noties.jlatexmath.** { *; }
-dontwarn org.jetbrains.annotations.**
# Vosk registers its native API via JNA; names and callback layouts are ABI.
-keep class org.vosk.** { *; }
-keep class com.sun.jna.** { *; }
-dontwarn java.awt.**
-keepattributes JavascriptInterface,RuntimeVisibleAnnotations
-keep class cn.oxfactory.mobile.preview.MirrorJsBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepclassmembers class * {
    @android.webkit.JavascriptInterface <methods>;
}
