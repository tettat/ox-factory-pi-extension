package cn.oxfactory.mobile.preview

import java.io.IOException
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test

class MirrorReleaseTest {
    @Test fun onlyThePackagedRendererGetsAScriptNonce() {
        val html = trustedMirrorShell()
        val n = Regex("<script nonce=\"([A-Za-z0-9+/]{32})\">").find(html)!!.groupValues[1]
        val policy = Regex("script-src ([^;]+);").find(html)!!.groupValues[1]
        assertEquals("'nonce-$n'", policy)
        assertTrue(html.indexOf("Content-Security-Policy") < html.indexOf("<script"))
        assertTrue(html.contains("frame-src 'none'"))
        assertTrue(html.contains("object-src 'none'"))
        assertFalse(trustedMirrorShell().contains(n))
    }
    @Test fun noModeRetryOnlyForExplicitlyIncompatibleRelay() = runBlocking {
        val modes = mutableListOf<String?>()
        val result = negotiateMirrorOpen { mode ->
            modes.add(mode)
            if (mode != null) throw IOException("INVALID_MIRROR_MESSAGE")
            "v1"
        }
        assertEquals("v1", result)
        assertEquals(listOf("dom", null), modes)
        for (reason in listOf("BROWSER_BUSY", "BROWSER_LOCAL_GRANT_DENIED", "BROWSER_DISCONNECTED")) {
            var calls = 0
            try {
                negotiateMirrorOpen<Unit> { calls++; throw IOException(reason) }
                fail("must propagate rejection")
            } catch (expected: IOException) { assertEquals(reason, expected.message) }
            assertEquals(1, calls)
        }
        var calls = 0
        assertEquals("dom", negotiateMirrorOpen { calls++; it })
        assertEquals(1, calls)
    }
}
