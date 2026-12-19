package cn.oxfactory.controlprobe;
import org.json.JSONObject;
import org.junit.Test;
import static org.junit.Assert.*;

public class ControlPolicyTest {
    JSONObject base(String action)throws Exception{return new JSONObject().put("operationId","test_12345678").put("createdAt",100000).put("action",action);}
    void rejects(JSONObject r){assertThrows(Exception.class,()->ControlPolicy.validate(r,100000));}
    @Test public void acceptsTap()throws Exception{assertEquals("tap",ControlPolicy.validate(base("tap").put("x",1).put("y",2),100000));}
    @Test public void acceptsSwipe()throws Exception{assertEquals("swipe",ControlPolicy.validate(base("swipe").put("x",1).put("y",2).put("x2",3).put("y2",4).put("durationMs",400),100000));}
    @Test public void acceptsBack()throws Exception{assertEquals("back",ControlPolicy.validate(base("back"),100000));}
    @Test public void rejectsShellAndExtra()throws Exception{rejects(base("shell"));rejects(base("back").put("command","id"));}
    @Test public void rejectsNumericInjection()throws Exception{rejects(base("tap").put("x","1;id").put("y",1));rejects(base("tap").put("x",1.5).put("y",1));}
    @Test public void rejectsCoordinatesAndDuration()throws Exception{rejects(base("tap").put("x",-1).put("y",1));rejects(base("swipe").put("x",1).put("y",2).put("x2",3).put("y2",4).put("durationMs",99999));}
    @Test public void rejectsStaleFutureAndMissing()throws Exception{rejects(base("back").put("createdAt",60000));rejects(base("back").put("createdAt",200000));rejects(new JSONObject());}
    @Test public void rejectsWrongFieldPerAction()throws Exception{rejects(base("back").put("x",1));}
    @Test public void requiresOwnResumedApp(){assertTrue(ControlPolicy.ownForeground("mResumedActivity: ActivityRecord{abc u0 cn.oxfactory.controlprobe/.ProbeActivity t1}"));assertFalse(ControlPolicy.ownForeground("mResumedActivity: ActivityRecord{abc u0 other.app/.Main t1}\n hist cn.oxfactory.controlprobe/.ProbeActivity"));assertFalse(ControlPolicy.ownForeground("mResumedActivity: ActivityRecord{abc u0 cn.oxfactory.controlprobe.evil/.ProbeActivity t1}"));}
}
