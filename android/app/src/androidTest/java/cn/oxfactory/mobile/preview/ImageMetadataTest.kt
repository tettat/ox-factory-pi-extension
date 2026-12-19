package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffXfermode
import androidx.exifinterface.media.ExifInterface
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.ByteArrayOutputStream
import java.io.DataOutputStream
import java.io.File
import java.io.RandomAccessFile
import java.util.UUID
import java.util.zip.CRC32
import kotlin.math.abs

/** Synthetic images only. Pixel-level checks exercise the shipped decoder,
 * not an alternative ImageDecoder/EXIF implementation in the test harness. */
@RunWith(AndroidJUnit4::class)
class ImageMetadataTest {
    private val colors=intArrayOf(Color.rgb(223,77,67),Color.rgb(48,168,89),Color.rgb(49,110,210),Color.rgb(241,194,58))
    private fun fixture(block:(File)->Unit) {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish"))
        val repo=(InstrumentationRegistry.getInstrumentation().targetContext.applicationContext as OxApplication).repository
        assertFalse("Isolated, logged-out test only",repo.state.value.authenticated)
        val root=File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir,"qa-metadata-${UUID.randomUUID()}").apply {mkdirs()}
        try {block(root)} finally {DecodedImages.clear();check(root.deleteRecursively())}
    }
    private fun raster(file:File,format:Bitmap.CompressFormat,transparent:Boolean=false) {
        val b=Bitmap.createBitmap(1600,960,Bitmap.Config.ARGB_8888)
        try {
            val c=Canvas(b);val p=Paint()
            colors.forEachIndexed {i,color->p.color=color;val x=(i%2)*800f;val y=(i/2)*480f;c.drawRect(x,y,x+800f,y+480f,p)}
            if(transparent){p.xfermode=PorterDuffXfermode(PorterDuff.Mode.CLEAR);c.drawRect(640f,384f,960f,576f,p)}
            file.outputStream().use {assertTrue(b.compress(format,100,it))}
        }finally {b.recycle()}
    }
    private fun assertCorners(b:Bitmap,order:IntArray) {
        order.forEachIndexed {i,index->
            val actual=b.getPixel(b.width*(if(i%2==0)1 else 3)/4,b.height*(if(i<2)1 else 3)/4)
            val expected=colors[index]
            assertTrue("Corner $i expected $expected, got $actual",abs(Color.red(actual)-Color.red(expected))<=12&&abs(Color.green(actual)-Color.green(expected))<=12&&abs(Color.blue(actual)-Color.blue(expected))<=12)
        }
    }
    @Test fun allEightExifOrientationsHaveCorrectPixelsAtThumbnailAndViewerSizes()=fixture {root->
        val orders=arrayOf(intArrayOf(0,1,2,3),intArrayOf(1,0,3,2),intArrayOf(3,2,1,0),intArrayOf(2,3,0,1),
            intArrayOf(0,2,1,3),intArrayOf(2,0,3,1),intArrayOf(3,1,2,0),intArrayOf(1,3,0,2))
        for(orientation in 1..8) {
            val f=File(root,"orientation-$orientation.jpg");raster(f,Bitmap.CompressFormat.JPEG)
            ExifInterface(f.path).apply {
                setAttribute(ExifInterface.TAG_ORIENTATION,orientation.toString())
                setAttribute(ExifInterface.TAG_ARTIST,"Synthetic QA only")
                saveAttributes()
            }
            val before=imageSha256(f)
            for(edge in listOf(768,2048)) {
                val b=DecodedImages.decode(f,edge)
                assertTrue(b.width<=edge&&b.height<=edge)
                assertEquals(orientation>=5,b.height>b.width)
                assertCorners(b,orders[orientation-1])
                assertTrue(b.allocationByteCount<=edge*edge*4)
                if(edge==768)assertSame("Thumbnail cache reuse",b,DecodedImages.decode(f,edge)) else b.recycle()
            }
            assertEquals("Decoding must never rewrite originals/metadata",before,imageSha256(f))
            assertEquals("Synthetic QA only",ExifInterface(f.path).getAttribute(ExifInterface.TAG_ARTIST))
        }
    }
    @Test fun pngAndWebpPreserveTransparencyAndColors()=fixture {root->
        for((name,format) in listOf("alpha.png" to Bitmap.CompressFormat.PNG,"alpha.webp" to Bitmap.CompressFormat.WEBP)) {
            val f=File(root,name);raster(f,format,true);val before=imageSha256(f)
            val b=DecodedImages.decode(f,768);assertCorners(b,intArrayOf(0,1,2,3))
            assertTrue(b.hasAlpha());assertEquals(0,Color.alpha(b.getPixel(b.width/2,b.height/2)))
            assertEquals(before,imageSha256(f))
        }
    }
    @Test fun gifFirstFrameIsDecodableWithoutClaimingAnimation()=fixture {root->
        val f=File(root,"one-pixel.gif")
        f.writeBytes(android.util.Base64.decode("R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",android.util.Base64.DEFAULT))
        val b=DecodedImages.decode(f,768);assertEquals(1,b.width);assertEquals(1,b.height)
    }
    @Test fun emptyCorruptOversizeAndHugeDimensionsAreRejectedBeforeLargeAllocation()=fixture {root->
        val empty=File(root,"empty.png").apply {writeBytes(byteArrayOf())}
        val corrupt=File(root,"corrupt.jpg").apply {writeBytes("Not an image".toByteArray())}
        val oversized=File(root,"oversized.png").apply {RandomAccessFile(this,"rw").use {it.setLength(MAX_IMAGE_BYTES+1)}}
        val huge=File(root,"dimensions.png")
        val header=ByteArrayOutputStream().also {DataOutputStream(it).use {s->s.writeInt(10_001);s.writeInt(10_001);s.write(byteArrayOf(8,6,0,0,0))}}.toByteArray()
        val idat=ByteArrayOutputStream().also {java.util.zip.DeflaterOutputStream(it).use {s->s.write(byteArrayOf(0,0,0,0,0))}}.toByteArray()
        huge.outputStream().use {o->
            val s=DataOutputStream(o);s.write(byteArrayOf(137.toByte(),80,78,71,13,10,26,10))
            fun chunk(name:String,data:ByteArray){val tag=name.toByteArray();s.writeInt(data.size);s.write(tag);s.write(data);val crc=CRC32();crc.update(tag);crc.update(data);s.writeInt(crc.value.toInt())}
            chunk("IHDR",header);chunk("IDAT",idat);chunk("IEND",byteArrayOf())
        }
        val bounds=android.graphics.BitmapFactory.Options().apply {inJustDecodeBounds=true}
        android.graphics.BitmapFactory.decodeFile(huge.path,bounds)
        assertEquals("Exercise our pixel-count guard, not only invalid-file rejection",10_001,bounds.outWidth)
        assertEquals(10_001,bounds.outHeight)
        for(f in listOf(empty,corrupt,oversized,huge))assertTrue("Must reject ${f.name}",runCatching {DecodedImages.decode(f,768)}.isFailure)
    }
    @Test fun extensionDoesNotOverrideActualJpegOrientation()=fixture {root->
        val f=File(root,"misnamed.png");raster(f,Bitmap.CompressFormat.JPEG)
        ExifInterface(f.path).apply {setAttribute(ExifInterface.TAG_ORIENTATION,"6");saveAttributes()}
        val b=DecodedImages.decode(f,768);assertTrue(b.height>b.width);assertCorners(b,intArrayOf(2,0,3,1))
    }
}
