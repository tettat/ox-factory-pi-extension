package cn.oxfactory.mobile.preview
import org.junit.Test
import org.junit.Rule
import org.junit.rules.TemporaryFolder
import org.junit.Assert.*
import java.util.Base64
class PhoneControlFramesTest {
    @get:Rule val temp=TemporaryFolder()
    private val jpeg=Base64.getEncoder().encodeToString(byteArrayOf(-1,-40,-1,-39))
    @Test fun sameOperationOnAnotherComputerOrHubCannotRead(){val store=PhoneControlFrames(temp.newFolder());assertTrue(store.save("hub|session","pc-one","capture_1234",jpeg));assertNotNull(store.read("hub|session","pc-one","capture_1234"));assertNull(store.read("hub|session","pc-two","capture_1234"));assertNull(store.read("other|session","pc-one","capture_1234"))}
    @Test fun noTraversalRemoteUrlsOrOversize(){val store=PhoneControlFrames(temp.newFolder());assertFalse(store.save("hub","pc","../outside",jpeg));assertFalse(store.save("hub","pc","capture_1234","https://evil.test/image"));assertFalse(store.save("hub","pc","capture_1234","A".repeat(190001)));assertNull(store.read("hub","pc","../../outside"))}
    @Test fun clearOnlyCurrentScopeAndComputer(){val store=PhoneControlFrames(temp.newFolder());store.save("hub-a","pc","capture_1234",jpeg);store.save("hub-b","pc","capture_1234",jpeg);store.clear("hub-a",listOf("pc"));assertNull(store.read("hub-a","pc","capture_1234"));assertNotNull(store.read("hub-b","pc","capture_1234"))}
    @Test fun imageMarkerOnlyAcceptsOpaqueOperation(){assertEquals("capture_1234",controlImageMarker.find("![工作屏](ox-phone-screen:capture_1234)")?.groupValues?.get(1));assertNull(controlImageMarker.find("![工作屏](file:///private/image.jpg)"));assertNull(controlImageMarker.find("![工作屏](ox-phone-screen:../../secret)"))}
}
