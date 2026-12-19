package cn.oxfactory.mobile.preview

import android.content.Context
import android.graphics.Canvas
import android.text.Spanned
import android.text.Layout
import android.text.style.ClickableSpan
import android.view.MotionEvent
import android.view.ViewConfiguration
import android.view.ViewGroup
import android.widget.TextView
import io.noties.markwon.ext.tables.TableRowSpan
import io.noties.markwon.ext.tables.TableTheme

/**
 * AndroidView may measure a child for a non-display pass without changing its
 * displayed bounds. TextView keeps that pass's Layout, so a later invalidation
 * can draw a character-wide paragraph inside a correctly sized Compose card.
 * Reconcile only a real mismatch, using this view's actual bounds (not screen
 * width). No parsing, timers, private APIs or per-frame text replacement.
 */
internal class MarkdownTextView(context: Context) : TextView(context) {
    var viewerSource:ViewerSource?=null
    private val linkTap = LinkTapGesture(ViewConfiguration.get(context).scaledTouchSlop.toFloat(), ViewConfiguration.getLongPressTimeout().toLong())
    private val cellPadding = TableTheme.create(context).tableCellPadding()
    init {
        layoutParams = ViewGroup.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT)
        setTextIsSelectable(true)
        // Keep Android's ArrowMovementMethod for native selection/copy. LinkMovementMethod
        // conflicts with selection; Markwon otherwise sees ArrowMovementMethod and skips links.
        linksClickable = false // Only the guarded tap below (or span accessibility action) navigates.
    }

    private fun clickableAt(event: MotionEvent): ClickableSpan? {
        val body = text as? Spanned ?: return null
        val layout = layout ?: return null
        val x = event.x - totalPaddingLeft + scrollX
        val y = event.y - totalPaddingTop + scrollY
        if (x < 0 || x >= layout.width || y < 0 || y >= layout.height) return null
        val line = layout.getLineForVertical(y.toInt())
        val offset = layout.getOffsetForHorizontal(line, x)
        val row = body.getSpans(offset, offset, TableRowSpan::class.java).firstOrNull()
        if (row != null) {
            // Public table cell layouts, not reflection or an invisible full-row hit target.
            val cell = runCatching { row.findLayoutForHorizontalOffset(x.toInt()) }.getOrNull() ?: return null
            val width = row.cellWidth(); if (width <= 0) return null
            val localX = x % width - cellPadding
            val localY = y - layout.getLineTop(line) - cellPadding
            return spanAt(cell, cell.text as? Spanned ?: return null, localX, localY)
        }
        return spanAt(layout, body, x, y)
    }

    private fun spanAt(layout: Layout, body: Spanned, x: Float, y: Float): ClickableSpan? {
        if (y < 0 || y >= layout.height || x < 0 || x >= layout.width) return null
        val line = layout.getLineForVertical(y.toInt())
        // A ReplacementSpan is one logical character even when its tile is
        // hundreds of pixels wide. Hit-test the visible tile, not its caret.
        for(img in body.getSpans(layout.getLineStart(line),layout.getLineEnd(line),io.noties.markwon.image.AsyncDrawableSpan::class.java)){
            val start=body.getSpanStart(img);val end=body.getSpanEnd(img)
            if(start<0 || start>=end || layout.getLineForOffset(start)!=line)continue
            val leading=layout.getPrimaryHorizontal(start)
            val width=img.drawable.bounds.width().toFloat()
            val left=if(layout.isRtlCharAt(start))leading-width else leading
            if(width>0 && x>=left && x<left+width){
                body.getSpans(start,end,ClickableSpan::class.java).firstOrNull{body.getSpanStart(it)<=start && body.getSpanEnd(it)>=end}?.let{return it}
            }
        }
        if (x < layout.getLineLeft(line) || x > layout.getLineRight(line)) return null
        val offset = layout.getOffsetForHorizontal(line, x)
        // Layout returns the nearest caret, not the glyph hit. The right half of
        // a replacement span (image), or of the last glyph, maps to its exclusive end.
        for (i in listOf(offset,offset-1)) {
            if(i < layout.getLineStart(line) || i >= layout.getLineEnd(line) || i >= body.length || body[i]=='\n') continue
            for(span in body.getSpans(i,i+1,ClickableSpan::class.java)){
                val start=maxOf(layout.getLineStart(line),body.getSpanStart(span))
                val end=minOf(layout.getLineVisibleEnd(line),body.getSpanEnd(span))
                if(start>=end)continue
                val path=android.graphics.Path();layout.getSelectionPath(start,end,path)
                val area=android.graphics.Region()
                area.setPath(path,android.graphics.Region(0,layout.getLineTop(line),layout.width,layout.getLineBottom(line)))
                if(area.contains(x.toInt(),y.toInt()))return span
            }
        }
        return null
    }

    override fun onTouchEvent(event: MotionEvent): Boolean {
        val candidate = if (event.actionMasked in listOf(MotionEvent.ACTION_DOWN, MotionEvent.ACTION_UP)) clickableAt(event) else null
        var open = false
        when (event.actionMasked) {
            MotionEvent.ACTION_DOWN -> linkTap.down(event.x,event.y,event.eventTime,if(hasSelection()) null else candidate)
            MotionEvent.ACTION_MOVE -> linkTap.move(event.x,event.y)
            MotionEvent.ACTION_UP -> open=linkTap.up(event.x,event.y,event.eventTime,candidate)
            MotionEvent.ACTION_CANCEL, MotionEvent.ACTION_POINTER_DOWN -> linkTap.cancel()
        }
        val handled = super.onTouchEvent(event)
        if (open && candidate != null) {
            (text as? android.text.Spannable)?.let{android.text.Selection.removeSelection(it)}
            performClick(); candidate.onClick(this); return true
        }
        return handled || (event.actionMasked==MotionEvent.ACTION_DOWN && candidate!=null)
    }

    override fun performClick(): Boolean { super.performClick(); return true }

    override fun onWindowFocusChanged(hasWindowFocus:Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        // A manually opened LAN image is now available; update its existing span
        // in place when returning, without a network request or rebuilding the list.
        val sp=text as? Spanned ?: return
        if(!hasWindowFocus)return
        for (span in sp.getSpans(0,sp.length,io.noties.markwon.image.AsyncDrawableSpan::class.java)){
            val d=span.drawable
            if(d.result is android.graphics.drawable.BitmapDrawable)continue
            val bitmap=ViewerImages.cached(d.destination) ?: continue
            d.setResult(android.graphics.drawable.BitmapDrawable(resources,bitmap).apply{setBounds(0,0,intrinsicWidth,intrinsicHeight)})
        }
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        // A cached message re-entering a lazy list must use current constraints.
        requestLayout()
    }

    override fun onDraw(canvas: Canvas) {
        val displayWidth = width - compoundPaddingLeft - compoundPaddingRight
        val current = layout
        if (displayWidth > 0 && current != null && current.width != displayWidth) {
            // Invalidate the cached measure, then use the public View lifecycle.
            // Reflow existing spans; preserve links, selection and formulas.
            forceLayout()
            measure(MeasureSpec.makeMeasureSpec(width, MeasureSpec.EXACTLY),
                MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED))
            // The corrected wrapping can change height. Let Compose update the
            // card on the next layout pass rather than keeping a clipped body.
            requestLayout()
        }
        super.onDraw(canvas)
    }
}
