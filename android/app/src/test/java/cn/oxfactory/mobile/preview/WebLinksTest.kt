package cn.oxfactory.mobile.preview

import org.commonmark.node.AbstractVisitor
import org.commonmark.node.Link
import org.commonmark.node.Text
import org.commonmark.parser.Parser
import org.junit.Assert.*
import org.junit.Test

class WebLinksTest {
    @Test fun onlyWebNavigationIsAllowed() {
        listOf("https://example.com/path?q=1#part", "http://192.168.50.10:8443/", "https://[::1]:8443/", "https://example.com/中文").forEach { assertTrue(it,safeWebLink(it)) }
        listOf("javascript:alert(1)","intent://open#Intent;end","file:///sdcard/a","content://a","tel:123","mailto:a@b.com","/relative","https:example.com", "https://a@b.com/", "https://a%40b@c.com/", "https://example.com\\@evil.com", "https://example.com/\n", " https://example.com", "https://example.com:70000/").forEach { assertFalse(it,safeWebLink(it)) }
    }
    @Test fun chinesePunctuationDoesNotBecomePartOfBareLinks() {
        val text="看https://example.com/文档，然后去（http://192.168.50.10:8443/）。"
        val links=webLinks(text)
        assertEquals(listOf("https://example.com/文档","http://192.168.50.10:8443/"),links.map{it.url})
        links.forEach {assertEquals(it.url,text.substring(it.start,it.end))}
    }
    @Test fun balancedUrlParenthesesSurviveProseDelimiters() {
        assertEquals(listOf("https://example.com/wiki/A_(B)","https://example.com/x"),webLinks("(https://example.com/wiki/A_(B)). [https://example.com/x],").map{it.url})
    }
    @Test fun lookalikePrefixesAndCredentialsAreNotAutolinked() {
        assertTrue(webLinks("abchttps://a.com s3://https://example.com https://x@y.com/").isEmpty())
    }
    @Test fun markdownLinksAndCodeAreNotRewritten() {
        val root=Parser.builder().build().parse("https://plain.example/a\n\n[https://label.example](https://target.example)\n\n`https://code.example`\n\n```\nhttps://fence.example\n```\n\n![https://image.example](https://image-target.example)")
        autoLinkWebUrls(root)
        val targets=mutableListOf<String>()
        root.accept(object:AbstractVisitor(){override fun visit(link:Link){targets+=link.destination;visitChildren(link)}})
        assertEquals(listOf("https://plain.example/a","https://target.example"),targets)
    }
    @Test fun autolinkingIsIdempotentAndPreservesVisibleText() {
        val root=Parser.builder().build().parse("前 https://a.example/a 后 https://b.example/x。");autoLinkWebUrls(root);autoLinkWebUrls(root)
        val targets=mutableListOf<String>();val text=StringBuilder()
        root.accept(object:AbstractVisitor(){override fun visit(link:Link){targets+=link.destination;visitChildren(link)};override fun visit(node:Text){text.append(node.literal)}})
        assertEquals(2,targets.size);assertEquals("前 https://a.example/a 后 https://b.example/x。",text.toString())
    }
    @Test fun urlLengthAndControlsAreBounded() {
        assertFalse(safeWebLink("https://example.com/"+"a".repeat(8192)))
        assertFalse(safeWebLink("https://example.com/a\u0000"))
    }
    @Test fun mathCodeAndPricesStayLiteral() {
        val root=parseMathMarkdown("\$x^2\$ 价格 \$12.50\$ `https://code.example` https://real.example")
        autoLinkWebUrls(root);val targets=mutableListOf<String>()
        root.accept(object:AbstractVisitor(){override fun visit(link:Link){targets+=link.destination}})
        assertEquals(listOf("https://real.example"),targets)
    }
}
