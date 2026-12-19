package cn.oxfactory.phonecontrol

/** Pure recovery decision; reconnect never grants permission or replays a call. */
internal object ControlRecovery {
    enum class Step { OFF, UNSUPPORTED, INSTALL, ACTIVATE, SHELL_REQUIRED, AUTHORIZE, READY, BINDING, BIND }
    fun step(wanted:Boolean,supported:Boolean,installed:Boolean,binder:Boolean,shell:Boolean,permission:Boolean,connected:Boolean,connecting:Boolean):Step = when {
        !wanted -> Step.OFF
        !supported -> Step.UNSUPPORTED
        !installed -> Step.INSTALL
        !binder -> Step.ACTIVATE
        !shell -> Step.SHELL_REQUIRED
        !permission -> Step.AUTHORIZE
        connected -> Step.READY
        connecting -> Step.BINDING
        else -> Step.BIND
    }
    fun delay(attempt:Int)=longArrayOf(1000,2000,5000,10000,20000,30000)[attempt.coerceIn(0,5)]
}
