package cn.oxfactory.mobile.preview.voice

import kotlin.math.hypot

/** Pure, monotonic-clock gesture machine. Dragging only resets the dwell:
 * pausing in the SAME touch may record. Recording never moves the ball. */
class BubbleGesture(private val slop:Float,private val cancelRadius:Float,private val hysteresis:Float,
    val dwell:Long=550L) {
    enum class Phase { IDLE, PRESS, DRAG, VOICE }
    sealed interface Effect {
        data object Open:Effect
        data object Dock:Effect
        data object StartVoice:Effect
        data class Drag(val dx:Float,val dy:Float):Effect
        data class CancelHint(val cancelled:Boolean):Effect
        data class Release(val cancelled:Boolean):Effect
    }
    var phase=Phase.IDLE;private set
    var cancelled=false;private set
    private var downAt=0L;private var stableAt=0L
    private var anchorX=0f;private var anchorY=0f;private var lastX=0f;private var lastY=0f
    fun down(x:Float,y:Float,now:Long) {phase=Phase.PRESS;cancelled=false;downAt=now;stableAt=now;anchorX=x;anchorY=y;lastX=x;lastY=y}
    fun move(x:Float,y:Float,now:Long):List<Effect> {
        if(phase==Phase.IDLE)return emptyList()
        val distance=hypot(x-anchorX,y-anchorY)
        if(phase==Phase.VOICE) {
            val next=if(cancelled)distance>cancelRadius-hysteresis else distance>cancelRadius
            return if(next!=cancelled){cancelled=next;listOf(Effect.CancelHint(next))}else emptyList()
        }
        val effects=mutableListOf<Effect>()
        if(distance>slop) {
            if(phase==Phase.PRESS) {effects+=Effect.Drag(x-anchorX,y-anchorY);phase=Phase.DRAG}
            else effects+=Effect.Drag(x-lastX,y-lastY)
            stableAt=now;anchorX=x;anchorY=y
        } else if(phase==Phase.DRAG)effects+=Effect.Drag(x-lastX,y-lastY)
        lastX=x;lastY=y
        return effects
    }
    fun tick(now:Long):List<Effect> {
        if(phase !in listOf(Phase.PRESS,Phase.DRAG)||now-stableAt<dwell)return emptyList()
        phase=Phase.VOICE;anchorX=lastX;anchorY=lastY;cancelled=false
        return listOf(Effect.StartVoice)
    }
    fun up(now:Long):List<Effect> {
        val effects=when(phase) {
            Phase.VOICE->listOf(Effect.Release(cancelled))
            Phase.PRESS->if(now-downAt<dwell)listOf(Effect.Open)else listOf(Effect.Dock)
            Phase.DRAG->listOf(Effect.Dock)
            Phase.IDLE->emptyList()
        };phase=Phase.IDLE;return effects
    }
    fun abort():List<Effect> {val e=if(phase==Phase.VOICE)listOf(Effect.Release(true))else listOf(Effect.Dock);phase=Phase.IDLE;return e}
}

/** Final-result / finger-up ordering is arbitrary. Cancel is terminal and a
 * transcript is emitted exactly once, never from partial recognition. */
class VoiceCommitGate {
    private var released=false;private var cancelled=false;private var final:String?=null;private var consumed=false
    fun release(cancel:Boolean):String? {if(released)return null;released=true;cancelled=cancel;return take()}
    fun result(text:String):String? {if(final!=null)return null;final=text.trim();return take()}
    fun cancel(){cancelled=true;consumed=true}
    private fun take():String? {
        if(consumed||cancelled||!released||final==null)return null
        consumed=true;return final!!.takeIf {it.isNotBlank()}
    }
}

fun cleanVoiceText(value:String):String = value.trim().replace(Regex("(?<=[\\p{IsHan}])\\s+(?=[\\p{IsHan}])"),"")
