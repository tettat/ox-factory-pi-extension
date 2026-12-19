package cn.oxfactory.mobile.preview

import java.net.URI
import org.commonmark.node.AbstractVisitor
import org.commonmark.node.Image
import org.commonmark.node.Link
import org.commonmark.node.Node
import org.commonmark.node.Text

/** External navigation only: never hand an intent/file/javascript URL to Android. */
fun safeWebLink(value: String): Boolean = value.length in 1..8192 &&
    value.none { it.isWhitespace() || it.isISOControl() || it == '\\' } && runCatching {
        val u = URI(value)
        u.scheme?.lowercase() in listOf("http", "https") && !u.host.isNullOrBlank() && u.userInfo == null &&
            (u.port == -1 || u.port in 1..65535)
    }.getOrDefault(false)

internal data class WebLinkRange(val start: Int, val end: Int, val url: String)
private val webAddress = Regex("https?://[^\\s<>\"`，。；：！？、【】「」《》“”‘’（）]+", RegexOption.IGNORE_CASE)

internal fun webLinks(text: String): List<WebLinkRange> = webAddress.findAll(text).mapNotNull { m ->
    if (m.range.first > 0 && text[m.range.first - 1] in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_/@") return@mapNotNull null
    var url = m.value.trimEnd('.', ',', ';', ':', '!', '?', '\'')
    // Prose punctuation is not part of the URL, but balanced URL parentheses are.
    while (url.isNotEmpty() && url.last() in ")]}") {
        val close = url.last(); val open = when (close) { ')' -> '('; ']' -> '['; else -> '{' }
        if (url.count { it == close } <= url.count { it == open }) break
        url = url.dropLast(1).trimEnd('.', ',', ';', ':', '!', '?', '\'')
    }
    if (safeWebLink(url)) WebLinkRange(m.range.first, m.range.first + url.length, url) else null
}.toList()

/** Link text nodes, not source Markdown: code, explicit targets, math and images stay untouched. */
internal fun autoLinkWebUrls(root: Node) {
    val nodes = mutableListOf<Text>()
    root.accept(object : AbstractVisitor() {
        override fun visit(link: Link) {} // Preserve the author's destination even if the label is a URL.
        override fun visit(image: Image) {}
        override fun visit(text: Text) { nodes += text }
    })
    for (node in nodes) {
        val text = node.literal; val links = webLinks(text)
        if (links.isEmpty()) continue
        var offset = 0
        for (link in links) {
            if (offset < link.start) node.insertBefore(Text(text.substring(offset, link.start)))
            node.insertBefore(Link(link.url, null).apply { appendChild(Text(link.url)) })
            offset = link.end
        }
        if (offset < text.length) node.insertBefore(Text(text.substring(offset)))
        node.unlink()
    }
}
