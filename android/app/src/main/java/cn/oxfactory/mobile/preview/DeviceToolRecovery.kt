package cn.oxfactory.mobile.preview

internal enum class DeviceToolRecovery { RETRY, REAUTHORIZE, SKIP_COMMAND }
internal fun deviceToolRecovery(httpStatus:Int?,commandAuthorization:Boolean=false)=when {
    commandAuthorization&&httpStatus in listOf(403,404)->DeviceToolRecovery.SKIP_COMMAND
    httpStatus in listOf(401,403,404)->DeviceToolRecovery.REAUTHORIZE
    else->DeviceToolRecovery.RETRY
}
