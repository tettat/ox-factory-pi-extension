package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ViewerLinksTest{
    @Test fun webAndImageDestinationsStayIntact(){
        val url="https://cdn.example.org/a%20b.PNG?sig=a%2Fb#image"
        assertEquals(ViewerTarget(ViewerKind.IMAGE,url),viewerTarget(url))
        assertEquals(ViewerKind.WEB,viewerTarget("https://example.org/report?x=.png").kind)
        assertEquals(ViewerKind.IMAGE,viewerTarget("https://example.org/image?id=22",true).kind)
    }
    @Test fun privateFilesAreNotWebAndAreNeverFetchedByPath(){
        assertEquals(ViewerTarget(ViewerKind.ATTACHMENT,"timg_abcd_1234"),viewerTarget("/api/talk-attachments/timg_abcd_1234/content"))
        assertEquals(ViewerKind.ATTACHMENT,viewerTarget("C:\\work\\.pi\\workers\\attachments\\web-talk\\timg_abc_123.jpg").kind)
        assertEquals(ViewerKind.WEB,viewerTarget("https://unknown.example/api/talk-attachments/timg_123456/content").kind)
        listOf("C:/User/example.png","sandbox:/mnt/data/a.jpg","./folder/note.md").forEach{assertEquals(ViewerKind.LOCAL,viewerTarget(it,true).kind)}
    }
    @Test fun privilegedSchemesAndCredentialsNeverNavigate(){
        listOf("file:///sdcard/Download/a","content://private/a","javascript:alert(1)","intent://test","data:text/html,test","https://u:p@example.org",
            "//example.org/x","https://example.org\\bad","https://example.org:65536","example\nname").forEach {assertEquals(it,ViewerKind.UNSUPPORTED,viewerTarget(it).kind)}
    }
    @Test fun onlyRegisteredSiblingsResolve(){
        val list=listOf("F:/share/docs/first.md","F:/share/docs/second.md")
        assertEquals(list[1],registeredDocument("./second.md",list[0],list))
        assertEquals(list[1],registeredDocument("F:\\share\\docs\\second.md","",list))
        assertNull(registeredDocument("../private.md",list[0],list))
    }
}
