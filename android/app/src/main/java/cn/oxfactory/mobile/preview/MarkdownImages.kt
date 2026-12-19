package cn.oxfactory.mobile.preview

import android.content.Context
import android.graphics.*
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Drawable
import android.text.TextPaint
import android.text.style.ClickableSpan
import android.view.View
import android.widget.TextView
import io.noties.markwon.*
import io.noties.markwon.image.*
import kotlinx.coroutines.*
import org.commonmark.node.Image
import java.util.WeakHashMap

/** Default Markwon core has an Image AST node but no usable async loader. */
internal class MarkdownImages(context:Context):AbstractMarkwonPlugin() {
    private val ctx=context.applicationContext
    private val jobs=WeakHashMap<AsyncDrawable,Job>()
    private val loader=object:AsyncDrawableLoader() {
        override fun placeholder(drawable:AsyncDrawable):Drawable=ImageTile(ctx)
        override fun load(drawable:AsyncDrawable) {
            if(viewerTarget(drawable.destination,true).kind!=ViewerKind.IMAGE) return
            cancel(drawable)
            jobs[drawable]=CoroutineScope(Dispatchers.Main.immediate).launch {
                try {
                    val bmp=ViewerImages.bitmap(ctx,drawable.destination,true)
                    if(drawable.isAttached) drawable.setResult(BitmapDrawable(ctx.resources,bmp).apply {
                        setBounds(0,0,intrinsicWidth.coerceAtLeast(1),intrinsicHeight.coerceAtLeast(1))
                    })
                } catch(e:CancellationException){throw e} catch(_:Exception){/* Tile remains an explicit tap target. */}
            }
        }
        override fun cancel(drawable:AsyncDrawable){jobs.remove(drawable)?.cancel()}
    }
    override fun configureConfiguration(builder:MarkwonConfiguration.Builder){builder.asyncDrawableLoader(loader)}
    override fun configureSpansFactory(builder:MarkwonSpansFactory.Builder){
        val factory=ImageSpanFactory()
        builder.setFactory(Image::class.java){cfg,props->
            val dest=ImageProps.DESTINATION.require(props)
            arrayOf(factory.getSpans(cfg,props), object:ClickableSpan(){
                override fun onClick(widget:View){openViewer(widget.context,dest,true,(widget as? MarkdownTextView)?.viewerSource)}
                override fun updateDrawState(ds:TextPaint){}
            })
        }
    }
    override fun beforeSetText(textView:TextView,markdown:android.text.Spanned){AsyncDrawableScheduler.unschedule(textView)}
    override fun afterSetText(textView:TextView){AsyncDrawableScheduler.schedule(textView)}
}
private class ImageTile(ctx:Context):Drawable(){
    private val density=ctx.resources.displayMetrics.density
    private val p=Paint(Paint.ANTI_ALIAS_FLAG)
    override fun getIntrinsicWidth()=(112*density).toInt()
    override fun getIntrinsicHeight()=(58*density).toInt()
    init {setBounds(0,0,intrinsicWidth,intrinsicHeight)}
    override fun draw(c:Canvas){
        c.save();c.translate(bounds.left.toFloat(),bounds.top.toFloat());c.scale(bounds.width()/112f,bounds.height()/58f)
        p.color=0xffe4edf1.toInt();p.style=Paint.Style.FILL;c.drawRoundRect(0f,0f,112f,58f,8f,8f,p)
        p.color=0xff426278.toInt();p.strokeWidth=1.8f;p.style=Paint.Style.STROKE;c.drawRoundRect(42f,18f,70f,40f,3f,3f,p)
        c.drawPath(Path().apply {moveTo(43f,36f);lineTo(51f,29f);lineTo(56f,33f);lineTo(61f,26f);lineTo(69f,34f)},p)
        p.style=Paint.Style.FILL;c.drawCircle(50f,24f,2f,p);c.restore()
    }
    override fun setAlpha(alpha:Int){};override fun setColorFilter(filter:ColorFilter?){};@Deprecated("Deprecated in Java") override fun getOpacity()=PixelFormat.TRANSLUCENT
}
