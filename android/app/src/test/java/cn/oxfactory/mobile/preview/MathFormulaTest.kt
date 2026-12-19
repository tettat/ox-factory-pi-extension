package cn.oxfactory.mobile.preview

import io.noties.markwon.ext.latex.JLatexMathBlock
import io.noties.markwon.ext.latex.JLatexMathNode
import org.commonmark.node.*
import org.junit.Assert.*
import org.junit.Test

class MathFormulaTest {
    private data class Parsed(val inline: MutableList<String> = mutableListOf(),
        val blocks: MutableList<String> = mutableListOf(), val text: StringBuilder = StringBuilder())
    private fun read(source: String) = Parsed().also { result ->
        parseMathMarkdown(source).accept(object : AbstractVisitor() {
            override fun visit(node: CustomNode) {
                if (node is JLatexMathNode) result.inline.add(node.latex()) else visitChildren(node)
            }
            override fun visit(node: CustomBlock) {
                if (node is JLatexMathBlock) result.blocks.add(node.latex()) else visitChildren(node)
            }
            override fun visit(node: Text) { result.text.append(node.literal) }
        })
    }

    @Test fun supportedInlineDelimitersProduceMathNodes() {
        assertEquals(listOf("x_i^2", "a+b", "\\frac{1}{2}", "c=d"),
            read("\$x_i^2\$、\$\$a+b\$\$、\\(\\frac{1}{2}\\)、正文 \\[c=d\\] 继续").inline)
    }

    @Test fun numericPricesAndCurrencyDoNotBecomeMath() {
        val source="价格 \$12.50\$，预算 \$5 and \$10；公式 \$2x+1\$。"
        val parsed=read(source)
        assertEquals(listOf("2x+1"),parsed.inline)
        assertTrue(parsed.text.toString().contains("价格 \$12.50\$，预算 \$5 and \$10"))
    }

    @Test fun escapedDollarInsideFormulaIsNotItsClosingDelimiter() {
        assertEquals(listOf("x+\\\$5"),read("\$x+\\\$5\$").inline)
        assertTrue(read("\\\$x\\\$ and \\\\(x\\\\)").inline.isEmpty())
    }

    @Test fun standaloneBracketsAndDollarBlocksHaveDisplayNodes() {
        val source="\\[\\frac{a}{b}\\]\n下一行\n\n$$\nx+y\n$$\n\n\\[\nc+d\n\\]"
        val parsed=read(source)
        assertEquals(listOf("\\frac{a}{b}","x+y","c+d"),parsed.blocks)
        assertTrue("same-line block must not consume the next line",parsed.text.contains("下一行"))
    }

    @Test fun displayMathInsideContainersUsesTheirMarkdownStructure() {
        assertEquals(listOf("x+y","a+b"),read("> \\[\n> x+y\n> \\]\n\n- 条目\n\n  $$\n  a+b\n  $$").blocks)
    }

    @Test fun unfinishedBlockRemainsReadableAndClosesWhenMoreTextArrives() {
        listOf("\\[" to "\\]", "$$" to "$$", "$$$" to "$$$").forEach { (open,close) ->
            val partial="$open\nx+y"
            assertTrue(read(partial).blocks.isEmpty())
            assertEquals(partial,read(partial).text.toString())
            assertEquals(listOf("x+y"),read("$partial\n$close").blocks)
        }
    }

    @Test fun prohibitedCommandsStayLiteralForAllDelimiters() {
        listOf("\\input{file}","\\includegraphics{https://example.com/a}","\\newcommand{\\foo}{x}","\\def\\foo{x}").forEach { formula ->
            listOf("\$$formula\$","\$\$$formula\$\$","\\($formula\\)","\\[$formula\\]","$$\n$formula\n$$").forEach { source ->
                val result=read(source)
                assertTrue(source,result.inline.isEmpty() && result.blocks.isEmpty())
                assertTrue(source,result.text.contains(formula))
            }
        }
    }

    @Test fun lengthAndNestingLimitsDoNotHideTheText() {
        listOf("x".repeat(2001),"{".repeat(65)+"x"+"}".repeat(65)).forEach { formula ->
            listOf("\$$formula\$","$$\n$formula\n$$","\\[$formula\\]").forEach { source ->
                val result=read(source)
                assertTrue(source.take(30),result.inline.isEmpty() && result.blocks.isEmpty())
                assertTrue(result.text.contains(formula))
            }
        }
        assertTrue(renderableMath("x".repeat(2000)))
        assertFalse(renderableMath("\\frac{a}{b"))
        assertTrue(renderableMath("\\left\\{ x \\right\\}"))
    }

    @Test fun openingAndClosingDollarRunsMustMatchInDisplayBlocks() {
        assertEquals(listOf("x\n$$\ny"),read("$$$\nx\n$$\ny\n$$$").blocks)
    }

    @Test fun normalMarkdownAndLiteralCodeCanSurroundRealMath() {
        val root=parseMathMarkdown("**结果** \$x_i\$，``\$not_math\$``，[资料](https://example.com/\$path\$)")
        assertTrue(root.firstChild.firstChild is StrongEmphasis)
        assertEquals(listOf("x_i"),read("**结果** \$x_i\$，``\$not_math\$``").inline)
        assertTrue(read("```\n\$not_math\$\n\n\$still_code\$").inline.isEmpty())
    }
}
