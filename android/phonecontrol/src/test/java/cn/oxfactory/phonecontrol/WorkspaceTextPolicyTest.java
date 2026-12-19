package cn.oxfactory.phonecontrol;
import java.io.IOException;
import org.junit.Test;
import static org.junit.Assert.*;

public class WorkspaceTextPolicyTest {
    @Test public void insertsAtCaretOrReplacesOnlySelection()throws Exception {
        assertEquals(new WorkspaceTextPolicy.Edit("甲乙中😸％丙丁",6),
            WorkspaceTextPolicy.plan("甲乙丙丁",2,2,"中😸％",true,-1));
        assertEquals(new WorkspaceTextPolicy.Edit("A换C",2),
            WorkspaceTextPolicy.plan("A😀BC",4,1,"换",true,-1));
        assertEquals(new WorkspaceTextPolicy.Edit("完整% 文\n末",7),
            WorkspaceTextPolicy.plan("",-1,-1,"完整% 文\n末",true,-1));
    }

    @Test public void refusesUnknownOrSplitSelectionSingleLineAndTruncation() {
        assertEquals("TEXT_SELECTION_UNAVAILABLE",assertThrows(IOException.class,
            ()->WorkspaceTextPolicy.plan("content",-1,-1,"a",true,-1)).getMessage());
        assertEquals("TEXT_SELECTION_UNAVAILABLE",assertThrows(IOException.class,
            ()->WorkspaceTextPolicy.plan("😀",1,1,"a",true,-1)).getMessage());
        assertEquals("TEXT_MULTILINE_UNSUPPORTED",assertThrows(IOException.class,
            ()->WorkspaceTextPolicy.plan("",0,0,"A\nB",false,-1)).getMessage());
        assertEquals("TEXT_FIELD_LIMIT",assertThrows(IOException.class,
            ()->WorkspaceTextPolicy.plan("abc",0,1,"长输入",true,4)).getMessage());
    }

    private String window(int n,int display,String pkg,String flags) {
        return "  Window #"+n+" Window{abc123 u0 "+pkg+"/.Sample}:\n"
            +"    mDisplayId="+display+" rootTaskId=4 mSession=fixture\n"
            +"    mOwnerUid=10101 showForAllUsers=false package="+pkg+" appop=NONE\n"
            +"    mAttrs={(0,0)(fillxfill) sim={adjust=resize} ty=BASE_APPLICATION\n"
            +"      fl="+flags+"\n      pfl=NO_MOVE_ANIMATION}\n"
            +"    Requested w=720 h=1280 mLayoutSeq=1\n";
    }
    @Test public void allowsOnlyKnownOrdinaryWorkDisplays()throws Exception {
        String primary=window(0,0,"primary.android","SECURE");
        String work=window(1,3,"safe.demo","LAYOUT_IN_SCREEN SPLIT_TOUCH");
        WorkspaceTextPolicy.requireOrdinaryWindow(primary+work,3,"safe.demo");
        assertThrows(IOException.class,()->WorkspaceTextPolicy.requireOrdinaryWindow(primary+work,0,"primary.android"));
        assertThrows(IOException.class,()->WorkspaceTextPolicy.requireOrdinaryWindow(primary+work,3,"other.demo"));
        assertThrows(IOException.class,()->WorkspaceTextPolicy.requireOrdinaryWindow(primary+work.replace("mAttrs=","Attributes="),3,"safe.demo"));
        assertThrows(IOException.class,()->WorkspaceTextPolicy.requireOrdinaryWindow(primary+window(1,3,"safe.demo","0x2000"),3,"safe.demo"));
        assertEquals("TEXT_FIELD_PROTECTED",assertThrows(IOException.class,
            ()->WorkspaceTextPolicy.requireOrdinaryWindow(primary+work+window(2,3,"safe.demo","FLAG_SECURE"),3,"safe.demo")).getMessage());
    }
}
