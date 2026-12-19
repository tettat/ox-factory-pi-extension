package cn.oxfactory.mobile.preview

/** Short stationary taps only. A swipe/long press/multi-touch must never navigate. */
internal class LinkTapGesture(private val slop: Float, private val longPressMillis: Long) {
    private var started = 0L
    private var x = 0f
    private var y = 0f
    private var target: Any? = null
    fun down(x: Float, y: Float, time: Long, target: Any?) {
        this.x = x; this.y = y; started = time; this.target = target
    }
    fun move(x: Float, y: Float) {
        if ((x - this.x) * (x - this.x) + (y - this.y) * (y - this.y) > slop * slop) cancel()
    }
    fun up(x: Float, y: Float, time: Long, target: Any?): Boolean {
        move(x, y)
        val ok = this.target != null && this.target === target && time - started in 0 until longPressMillis
        cancel(); return ok
    }
    fun cancel() { target = null }
}
