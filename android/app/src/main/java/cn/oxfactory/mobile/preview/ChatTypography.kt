package cn.oxfactory.mobile.preview

import android.content.Context
import android.graphics.Typeface
import android.text.SpannableString
import android.text.Spanned
import android.text.style.URLSpan
import android.view.View
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.LocalTextStyle
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.widget.TextViewCompat
import androidx.core.content.res.ResourcesCompat
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.util.concurrent.ConcurrentHashMap

/** Two immutable offline faces, loaded off the UI thread once; no Hub requests. */
internal object ChatTypefaces {
    private val faces = ConcurrentHashMap<ChatFont, Typeface>()
    fun cached(font: ChatFont): Typeface? = if (font == ChatFont.SYSTEM) Typeface.DEFAULT else faces[font]
    fun load(context: Context, font: ChatFont): Typeface {
        cached(font)?.let { return it }
        val id = when (font) { ChatFont.SERIF -> R.font.chat_serif; ChatFont.KAI -> R.font.chat_kai; else -> return Typeface.DEFAULT }
        return synchronized(faces) {
            faces[font] ?: (ResourcesCompat.getFont(context, id) ?: Typeface.DEFAULT).also { faces[font] = it }
        }
    }
}

@Composable internal fun rememberChatTypeface(font: ChatFont): Typeface {
    val context = LocalContext.current.applicationContext
    var face by remember(font) { mutableStateOf(ChatTypefaces.cached(font) ?: Typeface.DEFAULT) }
    LaunchedEffect(font) {
        face = withContext(Dispatchers.IO) { ChatTypefaces.load(context, font) }
    }
    return face
}

/** Only actual question/reply text opts in. Labels, receipts and input stay system-styled. */
@Composable internal fun ChatBodyText(text: String, font: ChatFont, modifier: Modifier = Modifier, queueSelection:QueueSelection?=null) {
    val face = rememberChatTypeface(font)
    val ink=LocalContentColor.current.toArgb();val accent=fc.accent.toArgb()
    val style=LocalTextStyle.current
    val size=style.fontSize.value.takeIf{it.isFinite()} ?: 16f
    val height=style.lineHeight.value.takeIf{it.isFinite()} ?: 24f
    val linked = remember(text) {
        SpannableString(text).apply {
            for(link in webLinks(text)) {
                setSpan(object:URLSpan(link.url){override fun onClick(widget:View){openWebOrNotify(widget.context,url)}},
                    link.start,link.end,Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
    }
    // Compose 1.7 LinkAnnotation consumes a hold on a link before SelectionContainer
    // sees it, then navigates on release. Use the same guarded, selectable view as
    // replies, but render the user's exact plain text (never parse it as Markdown).
    AndroidView(modifier=modifier,factory={ctx->MarkdownTextView(ctx).apply{
        setPadding(0,0,0,0);includeFontPadding=false;setHorizontallyScrolling(false)
    }},update={v->
        if(v.customSelectionActionModeCallback!==queueSelection)v.customSelectionActionModeCallback=queueSelection
        v.textSize=size;TextViewCompat.setLineHeight(v,(height*v.resources.displayMetrics.scaledDensity).toInt())
        v.setTextColor(ink);v.setLinkTextColor(accent);if(v.typeface !== face)v.typeface=face
        if(v.tag !== linked){v.text=linked;v.tag=linked}
    })
}
