package cn.oxfactory.phonecontrol;
import org.junit.Test;
import org.json.JSONObject;
import static org.junit.Assert.*;

public class ControlContractTest {
    @Test public void launchUsesRealAmFlagsAndNeverMainDisplay(){
        assertArrayEquals(new String[]{"/system/bin/am","start","-W","--display","3","-a","android.intent.action.MAIN","-c","android.intent.category.LAUNCHER","-f","0x18000000","-n","test.app/.Main"},ShellPlatform.launchArguments(3,"test.app/.Main"));
        try{ShellPlatform.launchArguments(0,"test.app/.Main");fail("main display accepted");}catch(IllegalArgumentException expected){}
    }
    @Test public void parsesAndroid16TopResumedWithoutMainFallback(){
        String d="Display #0 (activities from top to bottom):\n    topResumedActivity=ActivityRecord{172620286 u0 cn.oxfactory.mobile/.preview.PhoneControlPreviewActivity t8}\nDisplay #4 (activities from top to bottom):\n    topResumedActivity=ActivityRecord{22222 u0 test.app/.Main t10}";
        assertEquals("cn.oxfactory.mobile/.preview.PhoneControlPreviewActivity",ShellPlatform.resumed(d,0));assertEquals("test.app/.Main",ShellPlatform.resumed(d,4));assertEquals("",ShellPlatform.resumed(d,5));
    }
    private final String screen="screen_"+"a".repeat(32),frame="frame_"+"b".repeat(32);
    private JSONObject point()throws Exception{return new JSONObject().put("screen",screen).put("frame",frame).put("x",5).put("y",10);}
    private void reject(String action,JSONObject b){try{ControlContract.body(action,b);fail("accepted");}catch(IllegalArgumentException expected){}}
    @Test public void acceptsOnlyTypedActions()throws Exception {ControlContract.body("control.tap",point());reject("shell",new JSONObject());reject("control.capture",new JSONObject().put("displayId",0));}
    @Test public void rejectsCoordinatesAndWrongTypes()throws Exception {reject("control.tap",point().put("x",720));reject("control.tap",point().put("y",-1));reject("control.tap",point().put("x","5"));reject("control.tap",point().put("x",2.5));}
    @Test public void requiresFreshFrameHandle()throws Exception {reject("control.tap",point().put("frame",""));reject("control.tap",point().put("screen","0"));}
    @Test public void forbidsExtraKeysAndIntents()throws Exception {reject("control.open",new JSONObject().put("package","com.example.app;reboot"));reject("control.open",new JSONObject().put("package","com.example.app").put("intent","intent:#Intent"));}
    @Test public void hasNoGlobalKeysOrShell()throws Exception {reject("control.key",new JSONObject().put("screen",screen).put("frame",frame).put("key","home"));reject("control.key",new JSONObject().put("screen",screen).put("frame",frame).put("key",26));}
    @Test public void acceptsLiteralUnicodeAndPercent()throws Exception {
        String literal="中文 😀 ￥%s\n第二行";
        JSONObject body=new JSONObject().put("screen",screen).put("frame",frame).put("text",literal);
        ControlContract.body("control.text",body);assertEquals(literal,body.getString("text"));
    }
    @Test public void rejectsMalformedOrTooLongText()throws Exception {
        for(String t:new String[]{"","\u0000","a\tb","a\rb","\u007f","\u0080","\ud800","\udc00","a".repeat(501)})
            reject("control.text",new JSONObject().put("screen",screen).put("frame",frame).put("text",t));
    }
    @Test public void canonicalIndependentOfOrder()throws Exception {assertEquals(ControlContract.canonical(new JSONObject("{\"x\":1,\"y\":2}")),ControlContract.canonical(new JSONObject("{\"y\":2,\"x\":1}")));}
    @Test public void displaySectionsNeverFallBackToMain(){String d="Display #0 (activities from top to bottom)\n mResumedActivity: ActivityRecord{a u0 main.app/.Main t1}\nDisplay #3 (activities from top to bottom)\n mResumedActivity: ActivityRecord{b u0 work.app/.Screen t2}";assertEquals("main.app/.Main",ShellPlatform.resumed(d,0));assertEquals("work.app/.Screen",ShellPlatform.resumed(d,3));assertEquals("",ShellPlatform.resumed(d,9));assertFalse(ShellPlatform.packageOnDisplay(d,0,"work.app"));}
}
