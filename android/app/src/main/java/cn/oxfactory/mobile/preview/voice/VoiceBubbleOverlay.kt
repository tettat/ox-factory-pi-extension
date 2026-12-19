package cn.oxfactory.mobile.preview.voice

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.*
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.view.*
import android.view.animation.OvershootInterpolator
import android.widget.*
import kotlin.math.*

/** Two small native windows, never a full-screen transparent touch interceptor.
 * The decorative neck only widens the already-held gesture window. */
internal class VoiceBubbleOverlay(private val context:Context,left:Boolean,height:Float,private val reduceMotion:()->Boolean,
    private val effect:(BubbleGesture.Effect)->Unit,private val position:(Boolean,Float)->Unit) {
    private val wm=context.getSystemService(WindowManager::class.java)
    private val main=Handler(Looper.getMainLooper())
    private val density=context.resources.displayMetrics.density
    private fun dp(n:Float)=n*density
    private val gesture=BubbleGesture(ViewConfiguration.get(context).scaledTouchSlop.toFloat(),dp(104f),dp(16f))
    private val paint=Paint(Paint.ANTI_ALIAS_FLAG);private val path=Path()
    private var size=screen();private var top=dp(36f);private var bottom=size.y-dp(48f)
    private var x=if(left)dp(25f) else size.x-dp(25f)
    private var y=top+(bottom-top)*height
    private var edgeLeft=left;private var tether=true;private var cancelled=false;private var recording=false
    private var busy=false;private var alive=true;private var animation:ValueAnimator?=null;private var squash=1f
    private val blue=0xff234d72.toInt();private val yellow=0xfff2cd67.toInt();private val red=0xffa23e38.toInt()
    private val lp=WindowManager.LayoutParams(dp(56f).toInt(),dp(64f).toInt(),WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
        WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,PixelFormat.TRANSLUCENT).apply {
        gravity=Gravity.TOP or Gravity.LEFT;title="牛马工厂接线球";softInputMode=WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE
    }
    private val bubble=object:View(context) {
        init {contentDescription="语音接线球，轻点打开工厂，长按说话，拖动移位";isClickable=true;importantForAccessibility=IMPORTANT_FOR_ACCESSIBILITY_YES;setLayerType(LAYER_TYPE_SOFTWARE,null)}
        override fun performClick():Boolean {super.performClick();effect(BubbleGesture.Effect.Open);return true}
        override fun onTouchEvent(e:MotionEvent):Boolean {
            if(!alive)return false
            if(busy)return true
            when(e.actionMasked) {
                MotionEvent.ACTION_DOWN->{animation?.cancel();squash=1f;gesture.down(e.rawX,e.rawY,SystemClock.uptimeMillis());main.post(tick)}
                MotionEvent.ACTION_MOVE->handle(gesture.move(e.rawX,e.rawY,SystemClock.uptimeMillis()))
                MotionEvent.ACTION_UP->{main.removeCallbacks(tick);handle(gesture.up(SystemClock.uptimeMillis()))}
                MotionEvent.ACTION_CANCEL,MotionEvent.ACTION_POINTER_DOWN->{main.removeCallbacks(tick);handle(gesture.abort())}
            };return true
        }
        override fun onDraw(canvas:Canvas) {
            // View.x/y are local layout translations; these are SCREEN centres.
            val centerX=this@VoiceBubbleOverlay.x;val centerY=this@VoiceBubbleOverlay.y
            val cx=centerX-lp.x;val cy=centerY-lp.y;val radius=dp(23f)
            val color=if(cancelled)red else blue
            paint.color=color;paint.style=Paint.Style.FILL
            val edge=if(edgeLeft)0f else size.x.toFloat();val distance=abs(centerX-edge)
            if(tether&&!recording&&distance<dp(110f)) {
                val start=edge-lp.x;val direction=if(edgeLeft)1f else -1f
                val neck=dp(13f)*(1-(distance-dp(25f))/dp(85f)).coerceIn(.05f,1f)
                val mid=start+(cx-start)*.42f
                path.reset();path.moveTo(start,cy-dp(14f))
                path.cubicTo(start+direction*dp(10f),cy-dp(14f),mid-direction*dp(8f),cy-neck,mid,cy-neck)
                path.cubicTo(mid+direction*dp(12f),cy-neck,cx-direction*radius*.5f,cy-radius,cx,cy-radius)
                path.lineTo(cx,cy+radius)
                path.cubicTo(cx-direction*radius*.5f,cy+radius,mid+direction*dp(12f),cy+neck,mid,cy+neck)
                path.cubicTo(mid-direction*dp(8f),cy+neck,start+direction*dp(10f),cy+dp(14f),start,cy+dp(14f));path.close();canvas.drawPath(path,paint)
            }
            canvas.save();canvas.scale(squash,2f-squash,cx,cy)
            paint.setShadowLayer(dp(3f),0f,dp(2f),0x33000000);canvas.drawCircle(cx,cy,radius,paint);paint.clearShadowLayer()
            paint.color=yellow;canvas.drawCircle(cx,cy,dp(12f),paint)
            paint.color=color;paint.strokeWidth=dp(2.4f);paint.strokeCap=Paint.Cap.ROUND
            if(cancelled){canvas.drawLine(cx-dp(4f),cy-dp(4f),cx+dp(4f),cy+dp(4f),paint);canvas.drawLine(cx-dp(4f),cy+dp(4f),cx+dp(4f),cy-dp(4f),paint)}
            else for(i in -1..1){val h=dp(if(i==0)6f else 3f);canvas.drawLine(cx+dp(i*4f),cy-h,cx+dp(i*4f),cy+h,paint)}
            canvas.restore()
        }
    }
    private val tick=object:Runnable {override fun run(){if(!alive)return;handle(gesture.tick(SystemClock.uptimeMillis()));if(gesture.phase in listOf(BubbleGesture.Phase.PRESS,BubbleGesture.Phase.DRAG))main.postDelayed(this,35)}}
    private var panel:LinearLayout?=null;private var heading:TextView?=null;private var transcript:TextView?=null;private var wave:WaveView?=null
    private var panelParams:WindowManager.LayoutParams?=null
    init {
        wm.addView(bubble,lp)
        bubble.setOnApplyWindowInsetsListener {_,insets->
            if(Build.VERSION.SDK_INT>=30) {
                val bars=insets.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
                top=maxOf(dp(36f),bars.top+dp(30f));bottom=minOf(size.y-dp(48f),size.y-bars.bottom-dp(30f))
                if(y>bottom||y<top){abort();y=y.coerceIn(top,maxOf(top,bottom));layout()}
            };insets
        }
        layout();bubble.requestApplyInsets()
    }
    private fun screen():Point = if(Build.VERSION.SDK_INT>=30)wm.currentWindowMetrics.bounds.let {Point(it.width(),it.height())} else Point().also {@Suppress("DEPRECATION") wm.defaultDisplay.getSize(it)}
    private fun handle(effects:List<BubbleGesture.Effect>) {effects.forEach {e->when(e){
        is BubbleGesture.Effect.Drag->{x=(x+e.dx).coerceIn(dp(25f),size.x-dp(25f));y=(y+e.dy).coerceIn(top,maxOf(top,bottom));if(abs(x-(if(edgeLeft)0f else size.x.toFloat()))>dp(110f))tether=false;layout()}
        BubbleGesture.Effect.StartVoice->{recording=true;cancelled=false;layout();effect(e)}
        is BubbleGesture.Effect.CancelHint->{cancelled=e.cancelled;bubble.performHapticFeedback(HapticFeedbackConstants.CLOCK_TICK);bubble.invalidate();effect(e)}
        BubbleGesture.Effect.Dock->dock()
        BubbleGesture.Effect.Open->bubble.performClick()
        is BubbleGesture.Effect.Release->effect(e)
    }}}
    private fun layout() {
        if(!alive)return
        val near=tether&&!recording&&abs(x-(if(edgeLeft)0f else size.x.toFloat()))<dp(110f)
        val left=if(near&&edgeLeft)0f else (x-dp(28f)).coerceIn(0f,size.x-dp(56f))
        val right=if(near&&!edgeLeft)size.x.toFloat() else left+dp(56f)
        lp.x=left.roundToInt();lp.y=(y-dp(32f)).roundToInt();lp.width=maxOf(dp(56f).toInt(),(right-left).roundToInt());lp.height=dp(64f).toInt()
        wm.updateViewLayout(bubble,lp);bubble.invalidate()
        if(Build.VERSION.SDK_INT>=29)bubble.systemGestureExclusionRects=listOf(Rect(0,0,lp.width,lp.height))
    }
    fun haptic(){bubble.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS)}
    fun busy(value:Boolean){busy=value}
    fun abort(){main.removeCallbacks(tick);handle(gesture.abort())}
    fun dock() {
        recording=false;cancelled=false;busy=false;main.removeCallbacks(tick);edgeLeft=x<size.x/2;tether=true
        val from=x;val target=if(edgeLeft)dp(25f) else size.x-dp(25f)
        animation?.cancel()
        if(reduceMotion()){x=target;layout()} else {
            animation=ValueAnimator.ofFloat(0f,1f).apply {
                duration=300;interpolator=OvershootInterpolator(.8f)
                addUpdateListener {val p=it.animatedValue as Float;x=(from+(target-from)*p).coerceIn(dp(25f),size.x-dp(25f));squash=1f+.05f*sin(p.coerceIn(0f,1f)*Math.PI.toFloat());layout()}
                start()
            }
        }
        position(edgeLeft,((y-top)/(bottom-top).coerceAtLeast(1f)).coerceIn(0f,1f))
    }
    fun hint(name:String,text:String,status:String,cancel:Boolean=false,level:Float=0f) {
        if(!alive)return
        if(panel==null) {
            val p=LinearLayout(context).apply {orientation=LinearLayout.VERTICAL;setPadding(dp(18f).toInt(),dp(12f).toInt(),dp(18f).toInt(),dp(12f).toInt());background=GradientDrawable().apply {setColor(0xfffffbed.toInt());cornerRadius=dp(22f);setStroke(dp(1f).toInt(),0xffd8dece.toInt())}}
            // Opaque, small recording card: readable over any app. It consumes
            // touches in its own bounds, never passes an obscured click through.
            p.setOnTouchListener {_,event->if(event.actionMasked==MotionEvent.ACTION_DOWN)effect(BubbleGesture.Effect.Release(true));true}
            heading=TextView(context).apply {textSize=13f;setTextColor(blue);setSingleLine(true);ellipsize=TextUtils.TruncateAt.END};p.addView(heading)
            wave=WaveView(context);p.addView(wave,LinearLayout.LayoutParams(-1,dp(24f).toInt()))
            transcript=TextView(context).apply {textSize=16f;setTextColor(blue);maxLines=2;ellipsize=TextUtils.TruncateAt.END};p.addView(transcript)
            val width=minOf(size.x-dp(32f).toInt(),dp(320f).toInt())
            val pl=WindowManager.LayoutParams(width,WindowManager.LayoutParams.WRAP_CONTENT,WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,PixelFormat.TRANSLUCENT).apply {gravity=Gravity.TOP or Gravity.LEFT;title="牛马工厂语音状态"}
            p.measure(View.MeasureSpec.makeMeasureSpec(width,View.MeasureSpec.EXACTLY),View.MeasureSpec.makeMeasureSpec(dp(160f).toInt(),View.MeasureSpec.AT_MOST))
            pl.x=((x-width/2).coerceIn(dp(16f),size.x-width-dp(16f))).roundToInt()
            pl.y=(if(y-top>dp(180f))y-dp(180f)else y+dp(40f)).coerceIn(top-dp(10f),maxOf(top,bottom-dp(156f))).roundToInt()
            panel=p;panelParams=pl;wm.addView(p,pl)
        }
        heading?.text="$name · $status";heading?.setTextColor(if(cancel)red else blue)
        transcript?.text=text.ifBlank {if(cancel)"移回继续" else "请说话"};wave?.level=level;wave?.color=if(cancel)red else blue;wave?.invalidate()
    }
    fun hideHint(){panel?.let {runCatching {wm.removeView(it)}};panel=null;heading=null;transcript=null;wave=null;panelParams=null}
    fun configurationChanged(){abort();size=screen();top=dp(36f);bottom=size.y-dp(48f);x=if(edgeLeft)dp(25f)else size.x-dp(25f);y=y.coerceIn(top,bottom);hideHint();layout();bubble.requestApplyInsets()}
    fun close(){alive=false;main.removeCallbacksAndMessages(null);animation?.cancel();hideHint();runCatching {wm.removeView(bubble)}}
    private inner class WaveView(context:Context):View(context) {
        var level=0f;var color=blue
        override fun onDraw(c:Canvas){paint.color=color;paint.strokeWidth=dp(2.5f);paint.strokeCap=Paint.Cap.ROUND;for(i in 0..12){val h=dp(2f+level*(3+(i*7%11)));val px=width/2+dp((i-6)*7f);c.drawLine(px,height/2-h/2,px,height/2+h/2,paint)}}
    }
}
