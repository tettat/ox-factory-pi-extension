package cn.oxfactory.phonecontrol;

import org.json.JSONObject;
import java.util.Set;

/** Transport-neutral allowlist. No shell command, intent URI, file or raw display ID. */
public final class ControlContract {
    private ControlContract() {}
    public static final Set<String> ACTIONS = Set.of("control.status", "control.apps", "control.screens",
        "control.open", "control.close", "control.capture", "control.tap", "control.swipe", "control.key", "control.text");
    public static final Set<String> WRITES = Set.of("control.open", "control.close", "control.tap", "control.swipe", "control.key", "control.text");
    public static final Set<String> BASE_ACTIONS = Set.of("control.status", "control.apps", "control.screens");
    public static final int MAX_INPUT_TEXT = WorkspaceTextPolicy.MAX_INSERT;
    public static boolean validInputText(String value) { return WorkspaceTextPolicy.validInput(value); }
    public static final String PACKAGE_PATTERN = "[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+";
    public static void fields(JSONObject o, Set<String> allowed) {
        for (var it=o.keys();it.hasNext();) if (!allowed.contains(it.next())) throw new IllegalArgumentException("INVALID_FIELD");
    }
    public static String text(JSONObject o,String key,int max) {
        Object v=o.opt(key);
        if (!(v instanceof String) || ((String)v).isEmpty() || ((String)v).length()>max || ((String)v).indexOf('\0')>=0) throw new IllegalArgumentException("INVALID_TEXT");
        return (String)v;
    }
    public static long integer(JSONObject o,String key,long min,long max) {
        Object v=o.opt(key);
        if (!(v instanceof Number)) throw new IllegalArgumentException("INVALID_NUMBER");
        Number n=(Number)v;long x=n.longValue();
        if (!Double.isFinite(n.doubleValue()) || n.doubleValue()!=x || x<min || x>max) throw new IllegalArgumentException("INVALID_NUMBER");
        return x;
    }
    public static void body(String action,JSONObject b) {
        if (!ACTIONS.contains(action)) throw new IllegalArgumentException("UNSUPPORTED_ACTION");
        switch(action) {
            case "control.status": case "control.apps": case "control.screens": fields(b,Set.of());return;
            case "control.open":
                fields(b,Set.of("package"));
                if(!text(b,"package",160).matches(PACKAGE_PATTERN)) throw new IllegalArgumentException("INVALID_PACKAGE");return;
            case "control.close": case "control.capture": fields(b,Set.of("screen"));break;
            case "control.tap": fields(b,Set.of("screen","frame","x","y"));point(b,"x","y");break;
            case "control.swipe": fields(b,Set.of("screen","frame","x","y","x2","y2","durationMs"));point(b,"x","y");point(b,"x2","y2");integer(b,"durationMs",100,1500);break;
            case "control.key": fields(b,Set.of("screen","frame","key"));
                if(!Set.of("back","enter","delete","tab").contains(text(b,"key",10)))throw new IllegalArgumentException("UNSUPPORTED_KEY");break;
            case "control.text": fields(b,Set.of("screen","frame","text"));
                if(!validInputText(text(b,"text",MAX_INPUT_TEXT))) throw new IllegalArgumentException("TEXT_ENCODING_UNSUPPORTED");break;
        }
        if(!text(b,"screen",64).matches("screen_[a-f0-9]{32}"))throw new IllegalArgumentException("INVALID_SCREEN");
        if(Set.of("control.tap","control.swipe","control.key","control.text").contains(action) && !text(b,"frame",64).matches("frame_[a-f0-9]{32}"))throw new IllegalArgumentException("INVALID_FRAME");
    }
    private static void point(JSONObject b,String x,String y){integer(b,x,0,719);integer(b,y,0,1279);}
    public static String canonical(Object value) throws Exception {
        if(value instanceof JSONObject) {
            JSONObject o=(JSONObject)value;java.util.List<String> keys=new java.util.ArrayList<>();o.keys().forEachRemaining(keys::add);java.util.Collections.sort(keys);
            java.util.List<String> entries=new java.util.ArrayList<>();for(String k:keys)entries.add(JSONObject.quote(k)+":"+canonical(o.get(k)));
            return "{"+String.join(",",entries)+"}";
        }
        if(value==null||value==JSONObject.NULL)return "null";
        if(value instanceof String)return JSONObject.quote((String)value);
        if(value instanceof Number||value instanceof Boolean)return value.toString();
        throw new IllegalArgumentException("INVALID_VALUE");
    }
}
