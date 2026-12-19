package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class DesktopQrTest {
    @Test fun decodesTheActualDesktopEncoderMatrixWithoutNetwork() {
        val rows=javaClass.getResourceAsStream("/desktop-qr-synthetic.txt")!!.bufferedReader().use { it.readLines() }
        val scale=6;val size=(rows.size+8)*scale
        val pixels=IntArray(size*size) { i ->
            val y=i/size/scale-4;val x=i%size/scale-4
            if(y in rows.indices && x in rows.indices && rows[y][x]=='1') 0xff000000.toInt() else 0xffffffff.toInt()
        }
        val bitmap=com.google.zxing.BinaryBitmap(com.google.zxing.common.HybridBinarizer(com.google.zxing.RGBLuminanceSource(size,size,pixels)))
        val decoded=com.google.zxing.qrcode.QRCodeReader().decode(bitmap).text
        assertEquals("https://10.23.45.67:8443",parseDesktopQr(decoded))
    }
    @Test fun selectsOnlyTheAddress() {
        assertEquals(HOME_LAN_HTTP_ORIGIN,parseDesktopQr(HOME_LAN_HTTP_ORIGIN+"/"))
        assertEquals("https://10.2.3.4:8443",parseDesktopQr("https://10.2.3.4:8443"))
    }
    @Test fun refusesCredentialsInvitesCloudAndUnexpectedHttp() {
        for (s in listOf("https://example.com","https://127.0.0.1","https://169.254.1.2",
            "http://10.0.0.2:8443","http://192.168.50.10:22","https://name@192.168.1.2",
            HOME_LAN_HTTP_ORIGIN+"/#pair=secret",HOME_LAN_HTTP_ORIGIN+"/api/login",
            HOME_LAN_HTTP_ORIGIN+"?password=x","https://010.0.0.1","https://10.1.1.1@bad.test")) {
            assertNull(s,parseDesktopQr(s))
        }
    }
}
