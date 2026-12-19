package cn.oxfactory.mobile.preview

// Kept separate from design fixtures so the native app never initializes demo records.
fun formatTokens(value: Long): String = when {
    value >= 1_000_000_000_000_000L -> "%.2e".format(java.util.Locale.ROOT,value.toDouble())
    value >= 1_000_000_000_000L -> "%.2fT".format(java.util.Locale.ROOT,value/1_000_000_000_000.0)
    value >= 1_000_000_000 -> "%.2fB".format(java.util.Locale.ROOT,value/1_000_000_000.0)
    value >= 1_000_000 -> "%.2fM".format(java.util.Locale.ROOT,value/1_000_000.0)
    value >= 1_000 -> "%.1fK".format(java.util.Locale.ROOT,value/1_000.0)
    else -> value.toString()
}
