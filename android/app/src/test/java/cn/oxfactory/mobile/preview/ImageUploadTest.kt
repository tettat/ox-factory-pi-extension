package cn.oxfactory.mobile.preview

import org.junit.Assert.*
import org.junit.Test

class ImageUploadTest {
    private fun upload()=ImageUpload("account","pc","worker",LocalAttachment("id","a.png","image/png",123,"private-path"),"session")
    @Test fun roundTripAndScopesDoNotIncludeServerPathsOrAssumeReady() {
        val u=upload();assertEquals(u,ImageUpload.from(u.toJson()));assertFalse(u.ready)
        assertNotEquals(u.key,u.copy(account="another").key);assertNotEquals(u.key,u.copy(device="another").key);assertNotEquals(u.key,u.copy(worker="another").key)
        assertEquals("上传中",imageUploadLabel(u));assertEquals("重试上传",imageUploadLabel(u.copy(phase="failed")))
    }
    @Test fun reuseIsBoundedBeforeFactoryOrphanCollectionAndRejectsClockRollback() {
        val u=upload().copy(phase="ready",attachment=json("id" to "remote-id").toString(),completedAt=10000)
        assertTrue(canReuseImageUpload(u,10000));assertTrue(canReuseImageUpload(u,10000+30*60*1000))
        assertFalse(canReuseImageUpload(u,9999));assertFalse(canReuseImageUpload(u,10001+30*60*1000))
        assertFalse(canReuseImageUpload(u.copy(attachment="{}"),10000));assertFalse(canReuseImageUpload(u.copy(completedAt=0),10000))
        assertFalse(canReuseImageUpload(u.copy(phase="removed"),10000))
    }
}
