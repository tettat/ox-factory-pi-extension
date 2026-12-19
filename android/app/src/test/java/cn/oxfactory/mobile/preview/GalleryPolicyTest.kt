package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test
import java.io.File

class GalleryPolicyTest {
    @Test fun selectInUserOrderAndEnforceRemainingPositions(){
        val first=togglePhoto(emptyList(),9,2)
        assertEquals(listOf(9L,3L),togglePhoto(first,3,2))
        assertEquals(listOf(9L,3L),togglePhoto(listOf(9L,3L),4,2))
        assertEquals(listOf(3L),togglePhoto(listOf(9L,3L),9,2))
        assertTrue(togglePhoto(emptyList(),1,0).isEmpty())
    }
    @Test fun headersComeFromContentAndConversionIsExplicit(){
        assertEquals(PhotoHeader("image/jpeg"),inspectPhotoHeader(byteArrayOf(-1,-40,-1,99)))
        assertEquals(PhotoHeader("image/gif"),inspectPhotoHeader("GIF89a".toByteArray()))
        assertEquals(PhotoHeader("image/webp"),inspectPhotoHeader("RIFF1234WEBP".toByteArray()))
        fun iso(brand:String)=byteArrayOf(0,0,0,24)+"ftyp".toByteArray()+brand.toByteArray()+byteArrayOf(0,0,0,0)+"mif1heic".toByteArray()
        assertEquals(PhotoHeader("image/avif",true),inspectPhotoHeader(iso("avif")))
        assertEquals(PhotoHeader("image/heif",true),inspectPhotoHeader(iso("heic")))
        assertNull(inspectPhotoHeader("this is not a jpeg.jpg".toByteArray()))
        assertNull(inspectPhotoHeader(byteArrayOf(0,0,0,16)+"ftypmp42abcd".toByteArray()))
        assertEquals("我拍的.jpg",stagedPhotoName("/tmp/我拍的.heic","image/jpeg",true))
        assertEquals("照片.png",stagedPhotoName(null,"image/png"))
    }
    @Test fun streamingBoundsAndCancellationDoNotDependOnProviderMetadata(){
        val f=File.createTempFile("gallery-test",".png")
        try{
            val bytes=ByteArray(82000){7}
            assertEquals(82000L,copyPhotoStream(bytes.inputStream(),f,82000))
            assertArrayEquals(bytes,f.readBytes())
            assertTrue(runCatching {copyPhotoStream(bytes.inputStream(),f,81999)}.isFailure)
            assertTrue(runCatching {copyPhotoStream(ByteArray(0).inputStream(),f)}.isFailure)
            assertTrue(runCatching {copyPhotoStream(bytes.inputStream(),f){throw kotlinx.coroutines.CancellationException()}}.exceptionOrNull() is kotlinx.coroutines.CancellationException)
        }finally{f.delete()}
    }
    @Test fun samplesStayBoundedEvenForPanoramas(){
        assertEquals(1,photoSample(100,21,192))
        for(w in listOf(193,1001,23999,Int.MAX_VALUE)){val s=photoSample(w,150,192);assertTrue((w.toLong()+s-1)/s<=192)}
    }
}
