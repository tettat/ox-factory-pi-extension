package cn.oxfactory.phonecontrol;
import org.junit.Test;
import static org.junit.Assert.*;

public class WorkspacePolicyTest {
    @Test public void oldAndroidDoesNotAdvertiseIsolatedFocus() {
        for(int sdk=26;sdk<34;sdk++) assertEquals("WORKSPACE_REQUIRES_ANDROID_14",WorkspacePolicy.unavailable(sdk,true));
    }
    @Test public void runtimePermissionIsStillRequiredOnNewAndroid() {
        assertEquals("TRUSTED_DISPLAY_NOT_GRANTED",WorkspacePolicy.unavailable(36,false));
        assertEquals("",WorkspacePolicy.unavailable(34,true));
    }
    @Test public void requestsOwnFocusNotVirtualDeviceGroup() {
        int f=WorkspacePolicy.REQUEST_FLAGS;
        assertNotEquals(0,f&(1<<14));assertNotEquals(0,f&(1<<16));
        assertEquals(0,f&((1<<2)|(1<<4)|(1<<12)|(1<<15)));
        assertNotEquals(0,f&(1<<8));
    }
    @Test public void primaryOrStrippedFlagsAreNeverAccepted() {
        int f=WorkspacePolicy.REQUIRED_DISPLAY_FLAGS;
        assertFalse(WorkspacePolicy.isolated(0,f));assertTrue(WorkspacePolicy.isolated(2,f));
        for(int bit:new int[]{7,11,12})assertFalse(WorkspacePolicy.isolated(2,f&~(1<<bit)));
    }
    @Test public void localUserCanTakeOverWithoutCrossComputerAccess() {
        assertTrue(WorkspacePolicy.mayAccess("pc-a","local"));
        assertTrue(WorkspacePolicy.mayAccess("pc-a","pc-a"));
        assertFalse(WorkspacePolicy.mayAccess("pc-a","pc-b"));
        assertFalse(WorkspacePolicy.mayAccess("local","pc-a"));
    }
}
