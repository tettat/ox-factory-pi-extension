package cn.oxfactory.mobile.preview

import android.security.NetworkSecurityPolicy
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** No credentials or model calls. Checks the installed APK's actual manifest policy. */
@RunWith(AndroidJUnit4::class)
class HomeTransportPolicyTest {
    @Test fun cleartextIsLimitedToTheExplicitHomeIp() {
        val policy=NetworkSecurityPolicy.getInstance()
        assertTrue(policy.isCleartextTrafficPermitted(HOME_LAN_HOST))
        for(host in listOf("example.com","hub.example.com","8.8.8.8","192.168.31.237","$HOME_LAN_HOST.evil.example")) assertFalse(host,policy.isCleartextTrafficPermitted(host))
        assertFalse(policy.isCleartextTrafficPermitted)
    }
}
