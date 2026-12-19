package cn.oxfactory.mobile.preview

import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.ext.latex.JLatexMathBlock
import io.noties.markwon.ext.latex.JLatexMathNode
import io.noties.markwon.inlineparser.BackslashInlineProcessor
import io.noties.markwon.inlineparser.InlineProcessor
import io.noties.markwon.inlineparser.MarkwonInlineParser
import org.commonmark.node.CustomBlock
import org.commonmark.node.Node
import org.commonmark.node.Paragraph
import org.commonmark.node.Text
import org.commonmark.parser.Parser
import org.commonmark.parser.block.*

private const val MAX_MATH_LENGTH = 2000
private val forbiddenMathCommand = Regex("""\\(?:input|include(?:graphics)?|[egx]?def|let|futurelet|newcommand|renewcommand|providecommand|newenvironment|renewenvironment|require|catcode|csname)\b""")
private val numericPrice = Regex("[0-9., ]+")

internal fun renderableMath(source: String): Boolean {
    if (source.isBlank() || source.length > MAX_MATH_LENGTH || forbiddenMathCommand.containsMatchIn(source)) return false
    var depth = 0
    source.forEachIndexed { index, c ->
        if (!escapedAt(source, index)) {
            if (c == '{' && ++depth > 64) return false
            if (c == '}' && --depth < 0) return false
        }
    }
    return depth == 0
}

private fun escapedAt(source: String, index: Int): Boolean {
    var back = index - 1
    while (back >= 0 && source[back] == '\\') back--
    return (index - 1 - back) % 2 == 1
}

/** CommonMark itself owns code, escapes and link destinations; never rewrite the whole document. */
internal fun mathInlineFactory(): MarkwonInlineParser.FactoryBuilder = MarkwonInlineParser.factoryBuilder()
    .excludeInlineProcessor(BackslashInlineProcessor::class.java)
    .addInlineProcessor(MathInlineProcessor('$'))
    .addInlineProcessor(MathInlineProcessor('\\'))
    .addInlineProcessor(BackslashInlineProcessor())

private class MathInlineProcessor(private val trigger: Char) : InlineProcessor() {
    override fun specialCharacter() = trigger

    override fun parse(): Node? {
        val start = index
        val opening: String
        val closing: String
        if (trigger == '$') {
            var end = start
            while (end < input.length && input[end] == '$') end++
            opening = input.substring(start, end)
            closing = opening
            // Always consume rejected dollars ourselves so the library's more permissive
            // $$ processor cannot reinterpret them (or bypass the formula guard).
            if (opening.length > 2) { index = end; return text(opening) }
        } else {
            opening = when {
                input.startsWith("\\(", start) -> "\\("
                input.startsWith("\\[", start) -> "\\["
                else -> return null // normal CommonMark escape / hard line break
            }
            closing = if (opening == "\\(") "\\)" else "\\]"
        }
        val from = start + opening.length
        val limit = minOf(input.length - closing.length, from + MAX_MATH_LENGTH)
        var cursor = from
        while (cursor <= limit) {
            if (opening == "$" && input[cursor] == '\n') break
            if (input.startsWith(closing, cursor) && !escapedAt(input, cursor)) {
                val latex = input.substring(from, cursor)
                index = cursor + closing.length
                val singleDollarMath = opening != "$" ||
                    (latex.isNotEmpty() && !latex.first().isWhitespace() && !latex.last().isWhitespace() &&
                        !numericPrice.matches(latex) && input.getOrNull(index)?.isDigit() != true)
                return if (singleDollarMath && renderableMath(latex)) JLatexMathNode().apply { latex(latex) }
                else text(input, start, index)
            }
            cursor++
        }
        if (trigger == '\\') return null
        index = from
        return text(opening)
    }
}

/** A pending display block remains readable text until its closing delimiter arrives. */
private class PendingMathBlock(val opening: String, val closing: String, firstLine: String) : CustomBlock() {
    val source = StringBuilder(firstLine)
    val formula = StringBuilder()
    var closed = false
}

internal class MathBlockFactory : AbstractBlockParserFactory() {
    override fun tryStart(state: ParserState, matchedBlockParser: MatchedBlockParser): BlockStart? {
        if (state.indent >= 4) return BlockStart.none()
        val line = state.line.toString().substring(state.nextNonSpaceIndex)
        val dollars = line.takeWhile { it == '$' }
        val opening = when {
            line.startsWith("\\[") -> "\\["
            dollars.length >= 2 && line.substring(dollars.length).isBlank() -> dollars
            else -> return BlockStart.none()
        }
        val closing = if (opening == "\\[") "\\]" else opening
        val block = PendingMathBlock(opening, closing, line)
        val firstBody = line.substring(opening.length)
        if (opening == "\\[") {
            val end = bracketEnd(firstBody)
            if (end >= 0) {
                block.formula.append(firstBody.substring(0, end)); block.closed = true
            } else {
                // A closing bracket followed by prose belongs to the inline parser.
                if (firstBody.contains("\\]")) return BlockStart.none()
                if (firstBody.isNotEmpty()) block.formula.append(firstBody).append('\n')
            }
        }
        return BlockStart.of(MathBlockParser(block)).atIndex(state.line.length + 1)
    }
}

private fun bracketEnd(line: String): Int {
    val end = line.lastIndexOf("\\]")
    return if (end >= 0 && !escapedAt(line, end) && line.substring(end + 2).isBlank()) end else -1
}

private class MathBlockParser(private val math: PendingMathBlock) : AbstractBlockParser() {
    private var openingLinePending = true
    override fun getBlock() = math

    override fun tryContinue(state: ParserState): BlockContinue? {
        // A same-line \[...\] was already consumed. Do not swallow the NEXT line.
        if (math.closed) return BlockContinue.none()
        val line = state.line.toString().substring(state.index)
        val end = if (math.opening == "\\[") bracketEnd(line)
            else if (state.indent < 4 && line.trim() == math.closing) 0 else -1
        if (end >= 0) {
            math.source.append('\n').append(line)
            if (math.opening == "\\[") math.formula.append(line.substring(0, end))
            math.closed = true
            return BlockContinue.finished()
        }
        return BlockContinue.atIndex(state.index)
    }

    override fun addLine(line: CharSequence) {
        // CommonMark calls addLine("") after the opening line's atIndex(length + 1).
        if (openingLinePending) { openingLinePending = false; return }
        math.source.append('\n').append(line)
        math.formula.append(line).append('\n')
    }
}

internal fun prepareMathNodes(root: Node) {
    var child = root.firstChild
    while (child != null) {
        val next = child.next
        val replacement: Node? = when (child) {
            is PendingMathBlock -> {
                val latex = child.formula.toString().trim()
                if (child.closed && renderableMath(latex)) JLatexMathBlock().apply { latex(latex) }
                else Paragraph().apply { appendChild(Text(child.source.toString())) }
            }
            // Defense in depth for library-created nodes if parser registration changes.
            is JLatexMathBlock -> if (!renderableMath(child.latex()))
                Paragraph().apply { appendChild(Text("$$\n${child.latex()}\n$$")) } else null
            is JLatexMathNode -> if (!renderableMath(child.latex())) Text("$$${child.latex()}$$") else null
            else -> null
        }
        if (replacement != null) { child.insertBefore(replacement); child.unlink() }
        else prepareMathNodes(child)
        child = next
    }
}

/** Register before JLatexMathPlugin so these guarded blocks win over its default block parser. */
internal class MathMarkdownPlugin : AbstractMarkwonPlugin() {
    override fun configureParser(builder: Parser.Builder) { builder.customBlockParserFactory(MathBlockFactory()) }
    override fun beforeRender(node: Node) { prepareMathNodes(node) }
}
