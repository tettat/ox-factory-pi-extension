package cn.oxfactory.mobile.preview
import org.junit.Assert.*
import org.junit.Test
class DeviceToolRecoveryTest {
    @Test fun timeoutAndNetworkErrorsRetry(){for(s in listOf(null,408,429,500,503))assertEquals(DeviceToolRecovery.RETRY,deviceToolRecovery(s))}
    @Test fun sessionAndRouteRejectionWaitsForNormalAuthorization(){for(s in listOf(401,403,404))assertEquals(DeviceToolRecovery.REAUTHORIZE,deviceToolRecovery(s))}
    @Test fun oneRevokedCommandDoesNotDisableEverything(){for(s in listOf(403,404))assertEquals(DeviceToolRecovery.SKIP_COMMAND,deviceToolRecovery(s,true))}
    @Test fun expiredSessionIsNotSkippedAsIfSuccessful(){assertEquals(DeviceToolRecovery.REAUTHORIZE,deviceToolRecovery(401,true))}
}
