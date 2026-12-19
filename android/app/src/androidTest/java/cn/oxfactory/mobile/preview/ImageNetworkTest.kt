package cn.oxfactory.mobile.preview

import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import androidx.lifecycle.Lifecycle
import androidx.core.content.FileProvider
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.first
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.io.DataOutputStream
import java.security.MessageDigest
import java.util.zip.CRC32

/** Real Android ContentResolver -> network -> real Hub/Connector/adapter -> disk.
 * The employee/Hub records are disposable fixtures, never the user's factory. */
@RunWith(AndroidJUnit4::class)
class ImageNetworkTest {
    private fun hash(file:File):String {
        val digest=MessageDigest.getInstance("SHA-256")
        file.inputStream().use {s->val b=ByteArray(65536);while(true){val n=s.read(b);if(n<0)break;digest.update(b,0,n)}}
        return digest.digest().joinToString(""){"%02x".format(it)}
    }
    private fun boundaryPng(file:File,size:Long) {
        // A valid ancillary tEXt chunk, not a renamed random file or a giant bitmap.
        val pixel=android.util.Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4wAAAABJRU5ErkJggg==",android.util.Base64.DEFAULT)
        val type="tEXt".toByteArray();val keyword="fixture\u0000".toByteArray();val length=(size-pixel.size-12).toInt()
        file.parentFile!!.mkdirs()
        DataOutputStream(file.outputStream().buffered()).use {out->
            out.write(pixel,0,pixel.size-12);out.writeInt(length);out.write(type)
            val crc=CRC32();crc.update(type);out.write(keyword);crc.update(keyword)
            val block=ByteArray(65536){65};var left=length-keyword.size
            while(left>0){val n=minOf(left,block.size);out.write(block,0,n);crc.update(block,0,n);left-=n}
            out.writeInt(crc.value.toInt());out.write(pixel,pixel.size-12,12)
        }
    }
    @Test fun fullBoundaryUploadResumesAfterLostReceiptAndConnectorRestart()=runBlocking {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Emulator only; never modify a physical phone for this fixture"}
        val inst=InstrumentationRegistry.getInstrumentation();val context=inst.targetContext
        val input=File(context.filesDir,"qa-image-network.json");check(input.exists())
        val config=JSONObject(input.readText());input.delete()
        check(config.optBoolean("fixture")&&config.str("worker")=="qa-image-network-only"&&config.str("device").startsWith("qa_image_device_"))
        val origin=java.net.URI(config.str("origin"));check(origin.scheme=="http"&&origin.host==HOME_LAN_HOST&&origin.port in 28790..28799)
        val repo=(context.applicationContext as OxApplication).repository;val size=50L*1024*1024
        val source=File(context.filesDir,"received/qa-network-boundary.png");var outgoing:File?=null;var received:File?=null
        ActivityScenario.launch(AppActivity::class.java).use {scenario->
            try {
                repo.login(origin.toString(),config.str("code")).join();config.remove("code")
                withTimeout(20000){repo.state.first {it.authenticated&&it.devices.any {d->d.id==config.str("device")&&d.online}}}
                repo.selectDevice(config.str("device"));val worker=config.str("worker")
                assertEquals(worker,repo.state.value.workers.single().id)
                boundaryPng(source,size);assertEquals(size,source.length());val expectedHash=hash(source)
                val uri=FileProvider.getUriForFile(context,"${context.packageName}.files",source)
                val local=repo.importImage(worker,uri);outgoing=File(local.path)
                assertEquals(size,local.size);assertEquals(expectedHash,hash(outgoing!!))
                val before=System.currentTimeMillis();assertTrue(repo.send(worker,"隔离网络边界测试，不执行模型。"))
                val id=repo.state.value.deliveries.single().id
                scenario.moveToState(Lifecycle.State.CREATED) // AppActivity.onStop + real background sending service.
                withTimeout(60000){repo.state.first {s->s.deliveries.any {it.id==id&&it.phase=="upload_failed"}}}
                val failed=repo.state.value.deliveries.single();assertTrue(canResumeImageUpload(failed))
                assertTrue(deliveryUploadFraction(failed)!!>0f);assertTrue(File(local.path).exists())
                scenario.moveToState(Lifecycle.State.RESUMED)
                val resume=repo.resumeImageUpload(id)
                withTimeout(10000){repo.state.first {s->s.deliveries.any {it.id==id&&it.phase=="preparing"}}}
                scenario.moveToState(Lifecycle.State.CREATED)
                withTimeout(240000){resume.join();repo.state.first {s->s.deliveries.any {it.id==id&&it.phase=="delivered"}}}
                val delivered=repo.state.value.deliveries.single();assertEquals(id,delivered.id)
                val attachment=JSONObject(delivered.result).obj("request").arr("attachments").getJSONObject(0)
                assertEquals(size,attachment.optLong("size"))
                val downloaded=withTimeout(240000){repo.readImage(worker,attachment.str("id"))};received=downloaded.first
                assertEquals("image/png",downloaded.second);assertEquals(size,received!!.length());assertEquals(expectedHash,hash(received!!))
                java.io.RandomAccessFile(source,"rw").use {it.setLength(size+1)}
                assertTrue("One byte over the limit must be rejected before upload",runCatching {repo.importImage(worker,uri)}.exceptionOrNull() is IllegalArgumentException)
                assertEquals(1,LocalStore(context).deliveries(repo.state.value.account).size)
                File(context.filesDir,"qa-image-network-summary.json").writeText(json("fixture" to true,"bytes" to size,"sha256" to expectedHash,
                    "resumedSameDelivery" to true,"actualBackgroundLifecycle" to true,"durationMs" to System.currentTimeMillis()-before,
                    "originalUploadId" to local.id,"modelCalls" to 0).toString())
            } finally {
                config.remove("code");repo.logout().join();assertFalse("Own fixture session must be closed",repo.state.value.authenticated)
                source.delete();outgoing?.delete();received?.delete()
            }
        }
    }
}
