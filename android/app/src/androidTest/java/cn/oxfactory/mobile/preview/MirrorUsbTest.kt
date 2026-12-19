package cn.oxfactory.mobile.preview

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Assume.assumeTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.util.UUID

/** Only the separately installed viewerQa package + a short-lived synthetic Hub. Never the operator's session. */
@RunWith(AndroidJUnit4::class)
class MirrorUsbTest {
    @Test fun phoneOperatesExistingGuest()=runBlocking {
        val context=InstrumentationRegistry.getInstrumentation().targetContext
        val args=InstrumentationRegistry.getArguments()
        val code=args.getString("mirrorFixtureCode")
        assumeTrue(context.packageName.endsWith(".viewerqa")&&code!=null)
        val endpoint=requireNotNull(args.getString("mirrorFixtureOrigin"))
        val uri=java.net.URI(endpoint)
        require(uri.scheme=="http"&&uri.host==HOME_LAN_HOST&&uri.port in 1025..65535&&endpoint!=HOME_LAN_HTTP_ORIGIN)
        val hub=HubApi(endpoint,object:CookieStorage{
            private var data=JSONObject()
            override fun read()=data
            override fun write(value:JSONObject){data=value}
        })
        val link=MirrorChannel(hub,"fixturedevice");val v=UUID.randomUUID().toString()
        try {
            hub.login(requireNotNull(code));link.connect(this)
            val rows=link.call("mirrorList").arr("tabs").objects()
            val target=rows.single{it.str("title")=="同步测试"}.getString("target")
            fun ref()=json("view" to v,"target" to target)
            val doc=MirrorDocument.apply(null,link.call("mirrorOpen",ref().put("width",390).put("height",720)))
            val button=doc.nodes.single{it.kind=="button"&&it.text=="确认"}
            assertTrue(doc.nodes.any{it.kind=="raster"&&it.image.isNotEmpty()})
            assertTrue(doc.nodes.any{it.text=="等待"})
            val receipt=link.call("mirrorAct",ref().put("rev",doc.rev).put("epoch",doc.epoch).put("op","click").put("ref",button.ref))
            assertTrue(receipt.getBoolean("accepted"))
            withTimeout(5000){while(link.dirty.receive()!=v){ }}
            val wire=link.call("mirrorSync",ref().put("epoch",doc.epoch).put("rev",doc.rev))
            assertEquals("delta",wire.getString("kind"));val result=MirrorDocument.apply(doc,wire)
            assertTrue(result.nodes.any{it.text=="已选择"})
            link.call("mirrorClose",ref())
        } finally {link.close();hub.close()}
    }
}
