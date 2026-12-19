package cn.oxfactory.mobile.preview

import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.io.File

class OriginalImageExportTest {
    @Test fun safeLeafAndCorrectExtension(){
        val f=File("private-cache-key")
        assertEquals("结果图.png",OriginalImage(f,"C:\\temp\\结果图.jpeg","image/png").displayName())
        assertEquals("牛马工厂图片.gif",OriginalImage(f,"../.gif","image/gif").displayName())
        assertEquals("无扩展名.webp",OriginalImage(f,"无扩展名","image/webp").displayName())
        assertTrue(runCatching{OriginalImage(f,"X","text/html").displayName()}.isFailure)
    }
    @Test fun copiesOriginalNotPreview() {
        val file=File.createTempFile("chat-original-",".bin")
        try {
            val bytes=ByteArray(170123){(it*73).toByte()};file.writeBytes(bytes)
            val out=ByteArrayOutputStream();runBlocking{OriginalImage(file,"照片.jpg","image/jpeg").copyOriginal(out)}
            assertArrayEquals(bytes,out.toByteArray())
            file.writeBytes(byteArrayOf())
            assertTrue(runCatching{runBlocking{OriginalImage(file,"空.png","image/png").copyOriginal(out)}}.isFailure)
        } finally {file.delete()}
    }
}
