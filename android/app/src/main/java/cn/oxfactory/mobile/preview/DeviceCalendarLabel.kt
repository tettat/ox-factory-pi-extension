package cn.oxfactory.mobile.preview

/** Some OEM CalendarProviders expose a resource key instead of a display name.
 * Keep account/custom names intact; this only changes the settings label. */
internal fun deviceCalendarLabel(name: String): String = when (name) {
    "calendar_displayname_xiaomi" -> "小米日历"
    "" -> "日历"
    else -> name
}
