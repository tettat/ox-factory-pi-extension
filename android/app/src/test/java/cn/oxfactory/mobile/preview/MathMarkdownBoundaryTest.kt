package cn.oxfactory.mobile.preview

import org.commonmark.node.*
import org.commonmark.parser.Parser
import org.junit.Assert.assertEquals
import org.junit.Test

internal fun parseMathMarkdown(source: String): Node = Parser.builder()
    .inlineParserFactory(mathInlineFactory().build())
    .customBlockParserFactory(MathBlockFactory())
    .build().parse(source).also(::prepareMathNodes)

/** Real CommonMark nodes: assertions retain the exact inputs which failed before the fix. */
class MathMarkdownBoundaryTest {
    private fun parse(source: String): Node = parseMathMarkdown(source)
    private fun code(source: String): List<String> = mutableListOf<String>().also { result ->
        parse(source).accept(object : AbstractVisitor() {
            override fun visit(node: Code) { result.add(node.literal) }
            override fun visit(node: FencedCodeBlock) { result.add(node.literal) }
            override fun visit(node: IndentedCodeBlock) { result.add(node.literal) }
        })
    }

    @Test fun multiBacktickCodeDoesNotBecomeMath() {
        assertEquals(listOf("\$x\$", "a ` \$y\$"), code("``\$x\$`` and ``a ` \$y\$``"))
    }

    @Test fun shorterFenceDoesNotCloseLongerCodeFence() {
        assertEquals(listOf("```\n\$x\$\n"), code("````md\n```\n\$x\$\n````"))
    }

    @Test fun backticksDoNotCloseTildeFence() {
        assertEquals(listOf("```\n\$x\$\n"), code("~~~md\n```\n\$x\$\n~~~"))
    }

    @Test fun indentedFencesKeepTheirLiteralBody() {
        (0..3).forEach { spaces ->
            val indent = " ".repeat(spaces)
            assertEquals("indent=$spaces", listOf("\$x\$\n"), code("${indent}```\n${indent}\$x\$\n${indent}```"))
        }
    }

    @Test fun quoteAndListCodeKeepTheirLiteralBody() {
        assertEquals(listOf("\$x\$\n"), code("> ```\n> \$x\$\n> ```"))
        assertEquals(listOf("\$y\$\n"), code("- item\n\n  ```\n  \$y\$\n  ```"))
    }

    @Test fun fourSpaceCodeIsNotAFormula() {
        assertEquals(listOf("\$x\$\n\\[y=1\\]\n"), code("    \$x\$\n    \\[y=1\\]"))
    }

    @Test fun linkDestinationIsNeverRewritten() {
        val links = mutableListOf<String>()
        parse("[文档](https://example.com/\$build\$/notes)").accept(object : AbstractVisitor() {
            override fun visit(node: Link) { links.add(node.destination) }
        })
        assertEquals(listOf("https://example.com/\$build\$/notes"), links)
    }

    @Test fun escapedParenthesisMathRemainsLiteral() {
        val text = StringBuilder()
        parse("\\\\(x\\\\)").accept(object : AbstractVisitor() {
            override fun visit(node: Text) { text.append(node.literal) }
        })
        assertEquals("\\(x\\)", text.toString())
    }
}
