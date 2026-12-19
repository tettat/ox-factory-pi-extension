package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.provider.MediaStore
import androidx.test.filters.SdkSuppress
import androidx.test.platform.app.InstrumentationRegistry
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.File

class OriginalImageAlbumTest {
    @Test @SdkSuppress(minSdkVersion=29) fun savesExactBytesInPublicPictures() {
        val ctx=InstrumentationRegistry.getInstrumentation().targetContext
        val f=File.createTempFile("export-fixture-",".png",ctx.cacheDir)
        try{
            f.outputStream().use {assertTrue(Bitmap.createBitmap(3,4,Bitmap.Config.ARGB_8888).compress(Bitmap.CompressFormat.PNG,100,it))}
            val uri=runBlocking{saveOriginalToAlbum(ctx.contentResolver,OriginalImage(f,"回图验收.png","image/png"))}
            try {
                ctx.contentResolver.query(uri,arrayOf(MediaStore.MediaColumns.MIME_TYPE,MediaStore.MediaColumns.RELATIVE_PATH,MediaStore.MediaColumns.IS_PENDING),null,null,null)!!.use {
                    assertTrue(it.moveToFirst());assertEquals("image/png",it.getString(0));assertEquals("Pictures/牛马工厂/",it.getString(1));assertEquals(0,it.getInt(2))
                }
                assertArrayEquals(f.readBytes(),ctx.contentResolver.openInputStream(uri)!!.use {it.readBytes()})
            } finally {ctx.contentResolver.delete(uri,null,null)}
        } finally {f.delete()}
    }
}
