package cn.oxfactory.mobile.preview

/** Stable, local-only preference IDs. Never accept font paths or remote URLs. */
enum class ChatFont(val id: String, val label: String) {
    SYSTEM("system", "系统默认"), SERIF("serif", "宋体"), KAI("kai", "楷体");

    companion object {
        fun fromId(value: String?): ChatFont = entries.firstOrNull { it.id == value } ?: SYSTEM
    }
}
