package cn.oxfactory.mobile.preview

/** Statistics are read-only and slow: bounded polling without flooding a metered relay. */
fun usageReceiptDelay(attempt: Int): Long = when {
    attempt < 2 -> 1000L
    attempt < 4 -> 2000L
    else -> 4000L
}

fun usageCacheFresh(savedAt: Long, now: Long): Boolean = savedAt > 0 && now >= savedAt && now - savedAt < 60_000L

fun usageCacheKey(account: String, device: String, days: Int, date: String): String =
    "usage:${digest(org.json.JSONArray(listOf(account,device,days,date)).toString())}"
