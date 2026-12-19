package cn.oxfactory.phonecontrol;

import android.app.KeyguardManager;
import android.content.*;
import android.content.pm.*;
import android.graphics.*;
import android.hardware.display.VirtualDisplay;
import android.media.*;
import android.os.*;
import android.util.Base64;
import org.json.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.*;
import java.util.concurrent.*;

/** Shell UID2000 only; a detachable engine with no Hub, UI, credentials or TCP listener.
 * Remote authorization and durable operation reservation are the host adapter's job.
 * It never controls display 0 or force-stops a user's application. */
public final class ControlAgent extends IPhoneControl.Stub {
    private final Context context;
    private final int ownerUid;
    private final String hostPackage;
    private final ShellPlatform platform;
    private final HandlerThread frames=new HandlerThread("phone-control-frames");
    private final ScheduledExecutorService watchdog=Executors.newSingleThreadScheduledExecutor();
    private final Map<String,Screen> screens=new HashMap<>();
    private final Map<String,String> digests=new HashMap<>(),receipts=new HashMap<>();
    private Set<String> packages=Set.of();
    private volatile boolean active;
    private volatile long lastHeartbeat=SystemClock.elapsedRealtime();
    private static String random(String prefix){return prefix+UUID.randomUUID().toString().replace("-","");}
    private static final class Screen {
        String id=random("screen_"),owner,pkg,frame="",mainActivity="";
        long frameAt;
        boolean closed;
        VirtualDisplay display;ImageReader reader;Image image;
        int displayId(){return display.getDisplay().getDisplayId();}
        synchronized void image(Image next){if(closed){next.close();return;}if(image!=null)image.close();image=next;}
        synchronized void close(){if(closed)return;closed=true;if(display!=null)display.release();if(image!=null)image.close();image=null;if(reader!=null)reader.close();}
    }
    public ControlAgent(Context context)throws Exception {
        if(android.os.Process.myUid()!=2000)throw new SecurityException("SHELL_REQUIRED");
        this.context=context;hostPackage=context.getPackageName();
        ownerUid=context.getPackageManager().getApplicationInfo(hostPackage,0).uid;
        if(ownerUid<10000)throw new SecurityException("HOST_IDENTITY_INVALID");
        platform=new ShellPlatform(context);frames.start();
        watchdog.scheduleAtFixedRate(()->{if(SystemClock.elapsedRealtime()-lastHeartbeat>75000){active=false;synchronized(this){release();}System.exit(0);}},10,10,TimeUnit.SECONDS);
    }
    private void caller(){
        if(Binder.getCallingUid()!=ownerUid)throw new SecurityException("CALLER_DENIED");
        String[] pkgs=context.getPackageManager().getPackagesForUid(ownerUid);
        if(pkgs==null||pkgs.length!=1||!pkgs[0].equals(hostPackage))throw new SecurityException("CALLER_DENIED");
    }
    @Override public synchronized String configure(String raw) {
        caller();long identity=Binder.clearCallingIdentity();
        try {
            if(raw==null||raw.length()>5000)throw new IllegalArgumentException("INVALID_CONFIG");
            JSONObject config=new JSONObject(raw);ControlContract.fields(config,Set.of("packages"));
            JSONArray p=config.getJSONArray("packages");if(p.length()>20)throw new IllegalArgumentException("APP_LIMIT");
            Set<String> next=new HashSet<>();for(int i=0;i<p.length();i++) {
                Object value=p.get(i);if(!(value instanceof String)||!((String)value).matches(ControlContract.PACKAGE_PATTERN)||value.equals(hostPackage))throw new IllegalArgumentException("INVALID_PACKAGE");next.add((String)value);
            }
            release();packages=Set.copyOf(next);active=true;lastHeartbeat=SystemClock.elapsedRealtime();return status().toString();
        }catch(Exception e){release();return error("CONFIG_REJECTED",false);}
        finally{Binder.restoreCallingIdentity(identity);}
    }
    @Override public void heartbeat(){caller();if(active)lastHeartbeat=SystemClock.elapsedRealtime();}
    private JSONObject status()throws Exception{
        String reason=platform.workspaceUnavailable();
        Set<String> actions=new TreeSet<>(reason.isEmpty()?ControlContract.ACTIONS:ControlContract.BASE_ACTIONS);
        boolean workspaceText=reason.isEmpty()&&platform.workspaceTextAvailable();
        if(!workspaceText)actions.remove("control.text");
        return new JSONObject().put("ok",true).put("uid",android.os.Process.myUid()).put("pid",android.os.Process.myPid()).put("host",hostPackage).put("enabled",active).put("protocol",1).put("mainScreenControl",false).put("textEncoding",workspaceText?"unicode":"unavailable").put("maxScreens",1).put("width",720).put("height",1280)
            .put("workspaceAvailable",reason.isEmpty()).put("workspaceUnavailable",reason)
            .put("actions",new JSONArray(actions));
    }
    private void guard()throws Exception {
        if(!active||SystemClock.elapsedRealtime()-lastHeartbeat>75000)throw new SecurityException("CONTROL_DISABLED");
        if(context.getSystemService(KeyguardManager.class).isDeviceLocked())throw new SecurityException("DEVICE_LOCKED");
    }
    @Override public synchronized String call(String raw) {
        caller();long identity=Binder.clearCallingIdentity();String id="";boolean reserved=false;boolean textInput=false;boolean[] textAttempted={false};
        try {
            guard();if(raw==null||raw.length()>8000)throw new IllegalArgumentException("REQUEST_TOO_LARGE");
            JSONObject r=new JSONObject(raw);ControlContract.fields(r,Set.of("operationId","createdAt","owner","action","body"));
            id=ControlContract.text(r,"operationId",100);if(!id.matches("[A-Za-z0-9_-]{8,100}"))throw new IllegalArgumentException("INVALID_ID");
            String owner=ControlContract.text(r,"owner",160),action=ControlContract.text(r,"action",50);
            JSONObject b=r.getJSONObject("body");ControlContract.body(action,b);
            textInput=action.equals("control.text");
            String digest=Base64.encodeToString(MessageDigest.getInstance("SHA-256")
                .digest(ControlContract.canonical(r).getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP);
            if(digests.containsKey(id)) {
                if(!digests.get(id).equals(digest))throw new IllegalArgumentException("OPERATION_CONFLICT");
                return receipts.getOrDefault(id,error("OPERATION_UNCERTAIN",true));
            }
            long created=ControlContract.integer(r,"createdAt",0,Long.MAX_VALUE),now=System.currentTimeMillis();
            if(created>now+30000||now-created>120000)throw new IllegalArgumentException("REQUEST_EXPIRED");
            if(digests.size()>=1000)throw new IllegalArgumentException("SESSION_OPERATION_LIMIT");
            if(ControlContract.WRITES.contains(action)){digests.put(id,digest);reserved=true;}
            JSONObject result;
            switch(action) {
                case "control.status": result=status();break;
                case "control.apps": result=apps();break;
                case "control.screens":
                    JSONArray all=new JSONArray();for(Screen s:screens.values())if(WorkspacePolicy.mayAccess(s.owner,owner))all.put(info(s));result=new JSONObject().put("screens",all);break;
                case "control.open": result=open(owner,b.getString("package"));break;
                default:
                    Screen s=screens.get(b.getString("screen"));
                    if(s==null||!WorkspacePolicy.mayAccess(s.owner,owner))throw new SecurityException("SCREEN_NOT_OWNED");
                    if(action.equals("control.close")){s.close();screens.remove(s.id);result=new JSONObject().put("closed",true);break;}
                    screenGuard(s);
                    if(action.equals("control.capture")) {result=capture(s);break;}
                    if(!s.frame.equals(b.getString("frame"))||SystemClock.elapsedRealtime()-s.frameAt>60000)throw new SecurityException("FRAME_EXPIRED");
                    String mainBefore=ShellPlatform.resumed(platform.activities(),0);
                    if(mainBefore.isEmpty())throw new IOException("MAIN_DISPLAY_UNKNOWN");
                    guard();s.frame=""; // consume the observation before any side effect
                    if(owner.equals("local"))s.owner="local"; // a real local gesture takes over; the agent cannot keep clicking
                    switch(action) {
                        case "control.tap":platform.input(s.displayId(),"tap",b.get("x").toString(),b.get("y").toString());break;
                        case "control.swipe":platform.input(s.displayId(),"swipe",b.get("x").toString(),b.get("y").toString(),b.get("x2").toString(),b.get("y2").toString(),b.get("durationMs").toString());break;
                        case "control.key":platform.input(s.displayId(),"keyevent",Map.of("back","4","enter","66","delete","67","tab","61").get(b.getString("key")));break;
                        case "control.text":
                            if(!platform.workspaceTextAvailable()||Build.VERSION.SDK_INT<34)throw new IOException("TEXT_EDITOR_UNAVAILABLE");
                            WorkspaceEditor.insert(platform,s.displayId(),s.pkg,b.getString("text"),()->{
                                screenGuard(s);
                                if(!ShellPlatform.resumed(platform.activities(),0).equals(mainBefore))
                                    throw new SecurityException("MAIN_DISPLAY_CHANGED");
                            },()->{guard();textAttempted[0]=true;});
                            break;
                        default:throw new IllegalArgumentException("UNSUPPORTED_ACTION");
                    }
                    if(!ShellPlatform.resumed(platform.activities(),0).equals(mainBefore))throw new SecurityException("MAIN_DISPLAY_CHANGED");
                    // Dispatch is not a semantic success (e.g. a form being submitted).
                    result=new JSONObject().put("state","dispatched").put("screen",s.id).put("needsObservation",true);
                    if(textInput)result.put("inputVerified",true);
                    break;
            }
            String response=new JSONObject().put("ok",true).put("data",result).toString();
            if(response.length()>220000)throw new IOException("RESULT_TOO_LARGE");
            if(reserved)receipts.put(id,response);return response;
        }catch(Exception e){
            if(BuildConfig.DEBUG)android.util.Log.w("OxPhoneControl","Local debug operation failure",e);
            String code=(e instanceof SecurityException||e instanceof IllegalArgumentException||e instanceof IOException)?e.getMessage():"CONTROL_UNAVAILABLE";
            if(code==null||!code.matches("[A-Z_]+"))code="CONTROL_UNAVAILABLE";
            String response=error(code,reserved&&(!textInput||textAttempted[0]));if(reserved)receipts.put(id,response);return response;
        }finally{Binder.restoreCallingIdentity(identity);}
    }
    private JSONObject apps()throws Exception {
        JSONArray list=new JSONArray();for(String pkg:new TreeSet<>(packages)){
            Intent launch=context.getPackageManager().getLaunchIntentForPackage(pkg);if(launch==null)continue;
            ApplicationInfo a=context.getPackageManager().getApplicationInfo(pkg,0);
            list.put(new JSONObject().put("package",pkg).put("name",String.valueOf(a.loadLabel(context.getPackageManager())).substring(0,Math.min(80,a.loadLabel(context.getPackageManager()).length()))));
        }return new JSONObject().put("apps",list);
    }
    private JSONObject info(Screen s)throws Exception{return new JSONObject().put("screen",s.id).put("package",s.pkg).put("width",720).put("height",1280);}
    private JSONObject open(String owner,String pkg)throws Exception {
        String unavailable=platform.workspaceUnavailable();if(!unavailable.isEmpty())throw new IOException(unavailable);
        if(!packages.contains(pkg))throw new SecurityException("APP_NOT_ALLOWED");
        if(!screens.isEmpty())throw new IllegalArgumentException("SCREEN_LIMIT");
        Intent launch=context.getPackageManager().getLaunchIntentForPackage(pkg);
        if(launch==null||launch.getComponent()==null)throw new IllegalArgumentException("APP_NOT_LAUNCHABLE");
        String before=platform.activities();if(before.contains(" "+pkg+"/"))throw new IllegalArgumentException("APP_ALREADY_IN_USE");
        Screen s=new Screen();s.owner=owner;s.pkg=pkg;s.mainActivity=ShellPlatform.resumed(before,0);
        if(s.mainActivity.isEmpty())throw new IOException("MAIN_DISPLAY_UNKNOWN");
        try {
            s.reader=ImageReader.newInstance(720,1280,PixelFormat.RGBA_8888,3);
            s.reader.setOnImageAvailableListener(reader->{try {Image image=reader.acquireLatestImage();if(image!=null)s.image(image);}catch(IllegalStateException ignored){}},new Handler(frames.getLooper()));
            s.display=platform.display(s.reader.getSurface());
            guard();platform.run(ShellPlatform.launchArguments(s.displayId(),launch.getComponent().flattenToString()));
            screenGuard(s);
            if(!ShellPlatform.resumed(platform.activities(),0).equals(s.mainActivity))throw new SecurityException("MAIN_DISPLAY_CHANGED");
            screens.put(s.id,s);return info(s);
        }catch(Exception e){s.close();throw e;}
    }
    private void screenGuard(Screen s)throws Exception {
        if(s.closed||!WorkspacePolicy.isolated(s.displayId(),s.display.getDisplay().getFlags()))throw new SecurityException("DISPLAY_FOCUS_UNSUPPORTED");
        guard();String dump=platform.activities();
        if(!ShellPlatform.packageOnDisplay(dump,s.displayId(),s.pkg)||!ShellPlatform.resumed(dump,s.displayId()).startsWith(s.pkg+"/"))throw new SecurityException("WORKSPACE_APP_CHANGED");
        if(ShellPlatform.packageOnDisplay(dump,0,s.pkg)){s.close();screens.remove(s.id);throw new SecurityException("MAIN_DISPLAY_CONFLICT");}
    }
    private JSONObject capture(Screen s)throws Exception {
        synchronized(s) {
            if(s.image==null)throw new IllegalArgumentException("FRAME_NOT_READY");
            Image.Plane p=s.image.getPlanes()[0];int width=p.getRowStride()/p.getPixelStride();
            Bitmap padded=Bitmap.createBitmap(width,1280,Bitmap.Config.ARGB_8888);p.getBuffer().rewind();padded.copyPixelsFromBuffer(p.getBuffer());
            Bitmap crop=Bitmap.createBitmap(padded,0,0,720,1280);Bitmap small=Bitmap.createScaledBitmap(crop,540,960,true);
            ByteArrayOutputStream out=new ByteArrayOutputStream();small.compress(Bitmap.CompressFormat.JPEG,65,out);
            small.recycle();if(crop!=padded)crop.recycle();padded.recycle();
            if(out.size()>140000)throw new IOException("FRAME_TOO_LARGE");
            s.frame=random("frame_");s.frameAt=SystemClock.elapsedRealtime();
            return info(s).put("frame",s.frame).put("capturedAt",System.currentTimeMillis()).put("mimeType","image/jpeg").put("imageWidth",540).put("imageHeight",960).put("base64",Base64.encodeToString(out.toByteArray(),Base64.NO_WRAP));
        }
    }
    private static String error(String code,boolean uncertain){try{return new JSONObject().put("ok",false).put("error",code).put("mayHaveExecuted",uncertain).toString();}catch(Exception e){return "{\"ok\":false,\"error\":\"CONTROL_UNAVAILABLE\"}";}}
    private void release(){active=false;for(Screen s:screens.values())s.close();screens.clear();packages=Set.of();}
    @Override public void close(){caller();active=false;long identity=Binder.clearCallingIdentity();try{synchronized(this){release();}}finally{Binder.restoreCallingIdentity(identity);}}
    @Override public synchronized void destroy(){int uid=Binder.getCallingUid();if(uid!=ownerUid&&uid!=2000)throw new SecurityException("CALLER_DENIED");release();watchdog.shutdownNow();frames.quitSafely();platform.shutdown();System.exit(0);}
}
