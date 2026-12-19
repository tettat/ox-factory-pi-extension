package cn.oxfactory.controlprobe;

import org.json.JSONObject;
import java.util.Set;

/** Small structured commands only; never an arbitrary shell/URL/package API. */
public final class ControlPolicy {
    public static final String PACKAGE = "cn.oxfactory.controlprobe";
    public static String validate(JSONObject r, long now) throws Exception {
        Set<String> allowed=Set.of("operationId","createdAt","action","x","y","x2","y2","durationMs");
        for(var it=r.keys();it.hasNext();)if(!allowed.contains(it.next()))throw new IllegalArgumentException("UNKNOWN_FIELD");
        if(!(r.opt("operationId") instanceof String) || !r.getString("operationId").matches("[A-Za-z0-9_-]{8,100}"))throw new IllegalArgumentException("BAD_ID");
        long created=integer(r,"createdAt",0,Long.MAX_VALUE);
        if(created>now+1000 || now-created>30000)throw new IllegalArgumentException("EXPIRED");
        String action=r.getString("action");
        Set<String> used=Set.of("operationId","createdAt","action");
        switch(action){
            case "tap": integer(r,"x",0,8191);integer(r,"y",0,8191);used=Set.of("operationId","createdAt","action","x","y");break;
            case "swipe": for(String k:new String[]{"x","y","x2","y2"})integer(r,k,0,8191);integer(r,"durationMs",100,1500);used=allowed;break;
            case "back": break;
            default: throw new IllegalArgumentException("UNSUPPORTED_ACTION");
        }
        for(var it=r.keys();it.hasNext();)if(!used.contains(it.next()))throw new IllegalArgumentException("UNUSED_FIELD");
        return action;
    }
    static long integer(JSONObject r,String key,long min,long max)throws Exception{
        Object o=r.opt(key);if(!(o instanceof Number))throw new IllegalArgumentException("BAD_NUMBER");
        Number n=(Number)o;long v=n.longValue();if(n.doubleValue()!=v || v<min || v>max)throw new IllegalArgumentException("BAD_NUMBER");return v;
    }
    public static boolean ownForeground(String dump){
        for(String line:dump.split("\n"))if((line.contains("mResumedActivity:")||line.contains("topResumedActivity="))&&line.contains(" "+PACKAGE+"/"))return true;
        return false;
    }
}
