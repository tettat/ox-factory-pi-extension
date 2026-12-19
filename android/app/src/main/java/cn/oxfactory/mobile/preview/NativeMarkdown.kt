package cn.oxfactory.mobile.preview

import android.content.Context
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.viewinterop.AndroidView
import io.noties.markwon.Markwon
import io.noties.markwon.AbstractMarkwonPlugin
import io.noties.markwon.MarkwonConfiguration
import io.noties.markwon.ext.tables.TablePlugin
import io.noties.markwon.ext.strikethrough.StrikethroughPlugin
import io.noties.markwon.ext.tasklist.TaskListPlugin
import io.noties.markwon.inlineparser.MarkwonInlineParserPlugin
import io.noties.markwon.ext.latex.JLatexMathPlugin
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.commonmark.node.Node

fun openWeb(context: Context,value: String): Boolean = safeWebLink(value) && openViewer(context,value)
internal fun openWebOrNotify(context: Context,value: String) { openViewer(context,value) }

// One process-wide renderer pool, not a new unbounded pool for every message card.
private val mathRenderer = java.util.concurrent.Executors.newFixedThreadPool(2)

internal fun nativeMarkwon(context:Context,color:Int):Markwon =
        Markwon.builder(context).usePlugin(TablePlugin.create(context)).usePlugin(StrikethroughPlugin.create())
            .usePlugin(TaskListPlugin.create(context)).usePlugin(MarkwonInlineParserPlugin.create(mathInlineFactory())).usePlugin(MathMarkdownPlugin())
            .usePlugin(JLatexMathPlugin.create(16f*context.resources.displayMetrics.scaledDensity) { b -> b.inlinesEnabled(true); b.blocksEnabled(true); b.executorService(mathRenderer); b.theme().textColor(color).blockFitCanvas(true) })
            .usePlugin(MarkdownImages(context))
            .usePlugin(object: AbstractMarkwonPlugin() {
                override fun beforeRender(node: Node) { autoLinkWebUrls(node) }
                override fun configureConfiguration(builder: MarkwonConfiguration.Builder) {
                    builder.linkResolver { view, url -> openViewer(view.context,url,false,(view as? MarkdownTextView)?.viewerSource) }
                }
            }).build()

@Composable fun NativeMarkdown(text: String,modifier: Modifier=Modifier,chatFont: ChatFont=ChatFont.SYSTEM,source:ViewerSource?=null,selection:android.view.ActionMode.Callback?=null) {
    val context=LocalContext.current; val color=fc.ink.toArgb(); val link=fc.accent.toArgb()
    val face=rememberChatTypeface(chatFont)
    val markwon=remember(context,color,context.resources.configuration.fontScale) {nativeMarkwon(context,color)}
    var rendered by remember { mutableStateOf<CharSequence>(text) }
    // New spans on a face change also discard table layouts measured with the old face.
    LaunchedEffect(text,markwon,face) { rendered=withContext(Dispatchers.Default) { runCatching { synchronized(markwon) { markwon.toMarkdown(text) } }.getOrDefault(text) } }
    AndroidView(modifier=modifier,factory={ ctx -> MarkdownTextView(ctx).apply { textSize=16f; setTextIsSelectable(true); setLineSpacing(4f*resources.displayMetrics.density,1.12f); setPadding(0,0,0,0); setHorizontallyScrolling(false) } },
        update={ view -> view.viewerSource=source; if(view.customSelectionActionModeCallback!==selection)view.customSelectionActionModeCallback=selection
            view.setTextColor(color); view.setLinkTextColor(link); if(view.typeface !== face) view.typeface=face; if(view.tag !== rendered) {
            if(rendered is android.text.Spanned) markwon.setParsedMarkdown(view,rendered as android.text.Spanned) else view.text=rendered
            view.tag=rendered
        } })
}
