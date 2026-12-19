package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ChatFontTest {
    @Test fun stableLocalChoicesRoundTrip() {
        assertEquals(listOf("system", "serif", "kai"), ChatFont.entries.map { it.id })
        ChatFont.entries.forEach { assertEquals(it, ChatFont.fromId(it.id)) }
    }
    @Test fun missingObsoleteAndRemotePreferencesFallBackToSystem() {
        listOf(null, "", "times-new-roman", "https://example.com/font.ttf", "../../font", "KAI").forEach {
            assertEquals(ChatFont.SYSTEM, ChatFont.fromId(it))
        }
    }
}
