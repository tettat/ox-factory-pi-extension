package cn.oxfactory.mobile.preview

import android.content.ContentValues
import android.graphics.Bitmap
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.provider.MediaStore
import android.os.SystemClock
import androidx.core.content.FileProvider
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeout
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

/** Uses only QA-owned photos, URI grants and an isolated QA application id.
 * No production login, employee, screenshot or previously existing photo. */
@RunWith(AndroidJUnit4::class)
class LocalGalleryDeviceTest {
    private val inst get()=InstrumentationRegistry.getInstrumentation()

    @Test fun opaqueProviderImportsHeifAndAvifWithoutTouchingOriginals(){
        val ctx=inst.targetContext
        check(ctx.packageName=="cn.oxfactory.mobile.viewerqa")
        val root=File(ctx.filesDir,"received/qa-gallery-formats-"+UUID.randomUUID()).apply{mkdirs()}
        try{
            for(ext in listOf("heic","avif")){
                val source=File(root,"source-$ext.bin");inst.context.assets.open("gallery-fixtures/green.$ext").use{input->source.outputStream().use{input.copyTo(it)}}
                val old=imageSha256(source)
                val output=File(root,"staged-$ext")
                val result=ChatPhotoImport.stage(ctx.contentResolver,FileProvider.getUriForFile(ctx,"${ctx.packageName}.files",source),output)
                assertEquals("image/jpeg",result.mime);assertTrue(result.name.endsWith(".jpg"))
                val b=DecodedImages.decode(output,256,cacheable=false)
                assertEquals(64,b.width);assertEquals(40,b.height);assertTrue(Color.green(b.getPixel(15,15))>150);b.recycle()
                assertEquals(old,imageSha256(source))
            }
        }finally{root.listFiles()?.forEach{it.delete()};root.delete()}
    }

    @Test fun stagedPhotosReachIsolatedEmployeeAndFailedThumbnailRetriesOriginal()=runBlocking {
        val ctx=inst.targetContext;check(ctx.packageName=="cn.oxfactory.mobile.viewerqa")
        val cfg=File(ctx.filesDir,"qa-gallery-transfer.json")
        org.junit.Assume.assumeTrue("Requires isolated PC fixture",cfg.isFile)
        val c=JSONObject(cfg.readText());cfg.delete()
        val origin=c.str("origin");val device=c.str("device");val worker=c.str("worker")
        check(c.optBoolean("fixture") && origin=="http://$HOME_LAN_HOST:28797" && device.startsWith("qa_image_device_") && worker=="qa-image-network-only")
        val repo=(ctx.applicationContext as OxApplication).repository
        val root=File(ctx.filesDir,"received/qa-gallery-wire-"+UUID.randomUUID()).apply{mkdirs()}
        try{ActivityScenario.launch(AppActivity::class.java).use {
            repo.login(origin,c.str("code")).join();c.remove("code")
            withTimeout(25_000){repo.state.first {s->s.authenticated&&s.devices.any{d->d.id==device&&d.online}}}
            repo.selectDevice(device);repo.openWorker(worker)
            val heic=File(root,"camera.bin");inst.context.assets.open("gallery-fixtures/green.heic").use{input->heic.outputStream().use{input.copyTo(it)}}
            val source=File(root,"fixture.png")
            val rng=java.util.Random(41L);val pixels=IntArray(480*360){rng.nextInt() or 0xff000000.toInt()}
            val b=Bitmap.createBitmap(pixels,480,360,Bitmap.Config.ARGB_8888)
            try{source.outputStream().use{assertTrue(b.compress(Bitmap.CompressFormat.PNG,100,it))}}finally{b.recycle()}
            assertTrue(source.length()>262144)
            val files=listOf(source,heic).map{f->repo.importImage(worker,FileProvider.getUriForFile(ctx,"${ctx.packageName}.files",f))}
            assertEquals(listOf("image/png","image/jpeg"),files.map{it.mime})
            withTimeout(90_000){repo.state.first{s->files.all{f->s.imageUploads.any{it.file.id==f.id&&it.ready}}}}
            assertTrue(repo.send(worker,"相册传输验收","queue"))
            val receipt=withTimeout(90_000){repo.state.first{s->s.deliveries.any{d->d.worker==worker&&d.phase=="delivered"}}}.deliveries.first{d->d.worker==worker&&d.phase=="delivered"}
            val attachments=JSONObject(receipt.result).obj("request").arr("attachments").objects()
            assertEquals(2,attachments.size)
            repo.clearCache().join() // This is an isolated QA account; now exercise a cold remote read.
            val error=runCatching{repo.readImagePreview(worker,attachments[0],device)}.exceptionOrNull()
            assertEquals("IMAGE_PREVIEW_UNAVAILABLE",(error as? HubFailure)?.code)
            val (original,mime)=repo.readImagePreview(worker,attachments[0],device,allowOriginal=true)
            assertEquals("image/png",mime);assertEquals(imageSha256(source),imageSha256(original))
            val (preview,thumbMime)=repo.readImagePreview(worker,attachments[1],device)
            assertEquals("image/webp",thumbMime);assertTrue(DecodedImages.decode(preview,256).width>0)
            assertEquals(preview,repo.readImagePreview(worker,attachments[1],device).first)
        }}finally{if(repo.state.value.endpoint==origin)repo.logout().join();root.listFiles()?.forEach{it.delete()};root.delete()}
    }
    @Test fun fromMediaStoreAlbumThroughVerifiedChatPreview()=runBlocking {
        val ctx=InstrumentationRegistry.getInstrumentation().targetContext
        check(ctx.packageName=="cn.oxfactory.mobile.viewerqa"&&Build.VERSION.SDK_INT>=29)
        val resolver=ctx.contentResolver
        val nonce=UUID.randomUUID().toString().take(12);val dir="Pictures/OxGalleryQa-$nonce/"
        val made=mutableListOf<Uri>();val files=mutableListOf<File>()
        try {
            fun create(index:Int):Uri {
                val values=ContentValues().apply{
                    put(MediaStore.Images.Media.DISPLAY_NAME,"fixture-$index.png")
                    put(MediaStore.Images.Media.MIME_TYPE,"image/png")
                    put(MediaStore.Images.Media.RELATIVE_PATH,dir)
                    put(MediaStore.Images.Media.IS_PENDING,1)
                }
                val uri=checkNotNull(resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values));made+=uri
                val b=Bitmap.createBitmap(800,420,Bitmap.Config.ARGB_8888)
                try{b.eraseColor(if(index==0)Color.BLUE else Color.GREEN);resolver.openOutputStream(uri)!!.use{assertTrue(b.compress(Bitmap.CompressFormat.PNG,100,it))}}
                finally{b.recycle()}
                resolver.update(uri,ContentValues().apply{put(MediaStore.Images.Media.IS_PENDING,0)},null,null)
                return uri
            }
            create(0);val picked=create(1)
            val bucket=resolver.query(picked,arrayOf(MediaStore.Images.Media.BUCKET_ID),null,null,null)!!.use{assertTrue(it.moveToFirst());it.getLong(0)}
            val cols=ConversationGallery(resolver)
            val t=SystemClock.elapsedRealtime()
            val page1=cols.page(bucket,null,1)
            assertTrue(page1.more);assertEquals(1,page1.photos.size);val first=page1.photos.single()
            val page2=cols.page(bucket,first,1);assertFalse(page2.more);assertEquals(1,page2.photos.size)
            assertEquals(made.map{it.lastPathSegment}.toSet(),listOf(first,page2.photos.single()).map{it.id.toString()}.toSet())
            assertEquals(2,cols.albums().single{it.id==bucket}.count)
            val thumb=cols.thumb(first,192);assertTrue(thumb.width in 1..192 && thumb.height in 1..192)
            assertSame(thumb,cols.thumb(first,192))
            val stage=File.createTempFile("photo-qa-",".bin",ctx.cacheDir).also{files+=it}
            val photo=ChatPhotoImport.stage(resolver,picked,stage)
            assertEquals("image/png",photo.mime);assertEquals("fixture-1.png",photo.name)
            assertTrue(photo.size>0);resolver.openInputStream(picked)!!.use{assertArrayEquals(it.readBytes(),stage.readBytes())}
            val decoded=DecodedImages.decode(stage,256)
            assertEquals(Color.GREEN,decoded.getPixel(decoded.width/2,decoded.height/2))
            android.util.Log.i("OxGalleryQA","paged, selected, byte-identical PNG, thumbnail cache hit; totalMs="+(SystemClock.elapsedRealtime()-t))
            Unit
        }finally{
            files.forEach{it.delete()};made.forEach{uri->resolver.delete(uri,null,null)}
        }
    }
}
