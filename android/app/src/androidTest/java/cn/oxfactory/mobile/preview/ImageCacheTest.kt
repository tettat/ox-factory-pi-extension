package cn.oxfactory.mobile.preview

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File
import java.util.UUID

@RunWith(AndroidJUnit4::class)
class ImageCacheTest {
    private fun fixture(run:(ImageCache,File)->Unit) {
        check(android.os.Build.HARDWARE in listOf("ranchu","goldfish")){"Owned emulator only"}
        val parent=InstrumentationRegistry.getInstrumentation().targetContext.cacheDir.canonicalFile
        val root=File(parent,"qa-image-cache-${UUID.randomUUID()}")
        try {run(ImageCache(root),root)}finally {
            check(root.canonicalFile.parentFile==parent&&root.name.startsWith("qa-image-cache-"));root.deleteRecursively()
        }
    }
    private fun save(store:ImageCache,account:String="account",device:String="device",worker:String="worker",id:String="image"):Pair<File,String> {
        val temp=store.temporary();temp.writeBytes(ByteArray(257){(it%255).toByte()})
        val meta=json("id" to id,"size" to temp.length(),"mimeType" to "image/png","sha256" to imageSha256(temp))
        return store.save(account,device,worker,id,temp,meta)
    }
    @Test fun verifiedCacheSurvivesStoreRecreationAndHasNoTtl()=fixture {store,root->
        val saved=save(store);val expected=imageSha256(saved.first)
        assertTrue(saved.first.setLastModified(1))
        val hit=ImageCache(root).cached("account","device","worker","image")!!
        assertEquals("image/png",hit.second);assertEquals(expected,imageSha256(hit.first))
        assertNull(store.cached("another-account","device","worker","image"))
        assertNull(store.cached("account","another-device","worker","image"))
        assertNull(store.cached("account","device","another-worker","image"))
        assertNull(store.cached("account","device","worker","another-image"))
    }
    @Test fun corruptedBytesAndMetadataCannotBeReturned()=fixture {store,root->
        val saved=save(store);saved.first.writeBytes(ByteArray(257){7})
        assertNull(store.cached("account","device","worker","image"))
        save(store)
        val key=imageCacheKey("account","device","worker","image")
        File(root,"${digest("account")}/$key.json").writeText("{\"version\":1,\"mime\":\"text/html\"}")
        assertNull(store.cached("account","device","worker","image"))
        val temp=store.temporary().apply {writeBytes(byteArrayOf(1,2,3))}
        assertTrue(runCatching {store.save("account","device","worker","bad",temp,json("id" to "bad","size" to 3,"mimeType" to "image/png","sha256" to "0".repeat(64)))}.isFailure)
        assertNull(store.cached("account","device","worker","bad"))
    }
    @Test fun accountClearAndIncompleteCleanupNeverTouchDraftsOrAnotherAccount()=fixture {store,root->
        val ours=save(store);val other=save(store,account="other")
        val staged=File(root.parentFile,"qa-staged-${UUID.randomUUID()}").apply {writeText("draft/upload original")}
        try {
            val interrupted=store.temporary().apply {writeText("incomplete download")}
            store.clear("account")
            assertFalse(ours.first.exists());assertTrue(other.first.exists());assertTrue(staged.exists())
            assertTrue("Active incomplete transfers have a separate generation guard",interrupted.exists())
            store.discardIncomplete();assertFalse(interrupted.exists());assertTrue(other.first.exists());assertTrue(staged.exists())
            assertNotNull(store.cached("other","device","worker","image"))
        } finally {staged.delete()}
    }
    @Test fun legacyBytesNeedExactMessageMetadataBeforeOfflineAdoption()=fixture {store,root->
        val account="legacy-${UUID.randomUUID()}";val legacy=store.legacyFile(account,"pc","id")
        try {
            legacy.writeBytes(byteArrayOf(1,2,3,4));val meta=json("id" to "id","size" to 4,"mimeType" to "image/png","sha256" to imageSha256(legacy))
            assertNull(store.adoptLegacy(account,"pc","worker","id",json("id" to "id","size" to 4,"mimeType" to "image/png")))
            assertTrue(legacy.exists());assertNotNull(store.adoptLegacy(account,"pc","worker","id",meta));assertFalse(legacy.exists())
            assertNotNull(ImageCache(root).cached(account,"pc","worker","id"));assertNull(store.cached(account,"pc","other-worker","id"))
        } finally {legacy.delete()}
    }
}
