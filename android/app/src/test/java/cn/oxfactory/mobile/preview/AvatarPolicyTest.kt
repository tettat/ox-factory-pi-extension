package cn.oxfactory.mobile.preview

import org.json.JSONArray
import org.junit.Assert.*
import org.junit.Test
import java.security.MessageDigest

class AvatarPolicyTest {
    private val hash="a".repeat(64)
    private fun state()=HubUiState(account="account",selected="device",devices=listOf(
        HubDevice("device","设备",false,"viewer",json("workers" to JSONArray(listOf(json("id" to "same-worker","avatar" to hash)))))))
    @Test fun rejectsOversizeWrongHashOrNonWebp() {
        val bytes="RIFFxxxxWEBPxxxx".toByteArray()
        val digest=MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") {"%02x".format(it)}
        assertTrue(avatarBytesValid(bytes,digest));assertFalse(avatarBytesValid(bytes,hash))
        assertFalse(avatarBytesValid(ByteArray(16385),hash));assertFalse(validAvatarHash("../$hash"))
    }
    @Test fun lateAvatarCannotCrossAccountOrDevice() {
        val s=state();val files=mapOf("same-worker" to "/private/$hash.webp")
        assertEquals(s,s.withAvatarFiles("other-account","device",files))
        assertEquals(s,s.withAvatarFiles("account","other-device",files))
        assertEquals(files,s.withAvatarFiles("account","device",files).avatarFiles)
    }
    @Test fun lateAvatarCannotOverrideNewerHashOrDeletedWorker() {
        val s=state();val files=mapOf("same-worker" to "/private/${"b".repeat(64)}.webp","deleted" to "/private/$hash.webp")
        assertTrue(s.withAvatarFiles("account","device",files).avatarFiles.isEmpty())
    }
    @Test fun revokedDeviceCannotLeaveItsChatOrPortraitOnAnotherDevice() {
        val old=state().copy(activeWorker="same-worker",messages=listOf(MessageEntry("old","private",1)),avatarFiles=mapOf("same-worker" to "/private/$hash.webp"))
        val changed=old.withDevices(listOf(HubDevice("new-device","另一设备",true,"viewer",json())),10)
        assertEquals("new-device",changed.selected);assertEquals("",changed.activeWorker)
        assertTrue(changed.messages.isEmpty());assertTrue(changed.avatarFiles.isEmpty())
    }
}
