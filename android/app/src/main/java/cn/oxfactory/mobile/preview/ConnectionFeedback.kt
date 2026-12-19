package cn.oxfactory.mobile.preview

/** Automatic recovery must not repeatedly interrupt cached/offline reading.
 * A real expired session still needs attention; manual actions always report. */
fun announceConnectionFailure(userInitiated: Boolean, httpStatus: Int?): Boolean =
    userInitiated || httpStatus == 401
