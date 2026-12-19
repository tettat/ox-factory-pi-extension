package cn.oxfactory.phonecontrol;

import android.content.*;
import android.content.pm.*;
import android.hardware.display.*;
import android.os.*;
import android.view.Surface;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.*;

/** Runs only inside the authorized UID2000 UserService, never inside the host app.
 * Android shell attribution is its real UID, not an attempt to impersonate system/root.
 * API strategy referenced from scrcpy (Apache-2.0); implementation is local and bounded. */
final class ShellPlatform {
    final Context context;
    private final ExecutorService streams=Executors.newCachedThreadPool(r->{Thread t=new Thread(r,"phone-control-io");t.setDaemon(true);return t;});
    ShellPlatform(Context base){context=new ContextWrapper(base){
        @Override public String getPackageName(){return "com.android.shell";}
        @Override public String getOpPackageName(){return "com.android.shell";}
        @Override public AttributionSource getAttributionSource(){return new AttributionSource.Builder(2000).setPackageName("com.android.shell").build();}
        @Override public Context getApplicationContext(){return this;}
    };}
    String workspaceUnavailable() {
        return WorkspacePolicy.unavailable(Build.VERSION.SDK_INT,
            context.checkPermission("android.permission.ADD_TRUSTED_DISPLAY",android.os.Process.myPid(),2000)==PackageManager.PERMISSION_GRANTED);
    }
    boolean workspaceTextAvailable() {
        return Build.VERSION.SDK_INT >= 34 && context.checkPermission("android.permission.RETRIEVE_WINDOW_CONTENT",
            android.os.Process.myPid(), 2000) == PackageManager.PERMISSION_GRANTED;
    }
    void requireOrdinaryEditorWindow(int displayId,String pkg)throws Exception {
        if(!workspaceTextAvailable()) throw new IOException("TEXT_EDITOR_UNAVAILABLE");
        WorkspaceTextPolicy.requireOrdinaryWindow(run("/system/bin/dumpsys","window","windows"),displayId,pkg);
    }
    VirtualDisplay display(Surface surface)throws Exception {
        String unavailable=workspaceUnavailable();if(!unavailable.isEmpty())throw new IOException(unavailable);
        var constructor=DisplayManager.class.getDeclaredConstructor(Context.class);constructor.setAccessible(true);
        DisplayManager dm=constructor.newInstance(context);
        VirtualDisplay vd=dm.createVirtualDisplay("Phone control workspace",720,1280,320,surface,WorkspacePolicy.REQUEST_FLAGS);
        if(vd==null||vd.getDisplay().getDisplayId()==0)throw new IOException("DISPLAY_UNAVAILABLE");
        try {
            if(!WorkspacePolicy.isolated(vd.getDisplay().getDisplayId(),vd.getDisplay().getFlags()))throw new IOException("DISPLAY_FOCUS_UNSUPPORTED");
            // Never let the workspace request a keyboard on the physical screen.
            Object wm=Class.forName("android.view.WindowManagerGlobal").getMethod("getWindowManagerService").invoke(null);
            wm.getClass().getMethod("setDisplayImePolicy",int.class,int.class).invoke(wm,vd.getDisplay().getDisplayId(),2);
            if(!Integer.valueOf(2).equals(wm.getClass().getMethod("getDisplayImePolicy",int.class).invoke(wm,vd.getDisplay().getDisplayId())))throw new IOException("DISPLAY_IME_UNSUPPORTED");
        } catch(Exception e) {vd.release();throw new IOException("DISPLAY_IME_UNSUPPORTED",e);}
        return vd;
    }
    String run(String... argv)throws Exception {
        java.lang.Process p=new ProcessBuilder(argv).start();
        Future<byte[]> out=streams.submit(()->read(p.getInputStream(),1500000));Future<byte[]> err=streams.submit(()->read(p.getErrorStream(),16000));
        try {
            if(!p.waitFor(6,TimeUnit.SECONDS))throw new IOException("PLATFORM_TIMEOUT");
            String value=new String(out.get(1,TimeUnit.SECONDS),StandardCharsets.UTF_8);byte[] error=err.get(1,TimeUnit.SECONDS);
            if(p.exitValue()!=0||error.length>0||value.contains("Error:")||value.contains("Exception")){
                if(BuildConfig.DEBUG){String errText=new String(error,StandardCharsets.UTF_8);android.util.Log.w("OxPhoneControl","Platform exit="+p.exitValue()+" stderr="+errText.substring(0,Math.min(errText.length(),500)));}
                throw new IOException("PLATFORM_REJECTED");
            }return value;
        } finally {if(p.isAlive())p.destroyForcibly();out.cancel(true);err.cancel(true);p.getInputStream().close();p.getErrorStream().close();p.getOutputStream().close();}
    }
    private byte[] read(InputStream in,int max)throws Exception {ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] b=new byte[8192];for(int n;(n=in.read(b))>=0;){if(out.size()+n>max)throw new IOException("OUTPUT_LIMIT");out.write(b,0,n);}return out.toByteArray();}
    String activities()throws Exception{return run("/system/bin/dumpsys","activity","activities");}
    static String[] launchArguments(int display,String component) {
        if(display<=0)throw new IllegalArgumentException("MAIN_DISPLAY_FORBIDDEN");
        // am has no --activity-new-task switch. Explicit Intent flags are portable.
        return new String[]{"/system/bin/am","start","-W","--display",String.valueOf(display),"-a","android.intent.action.MAIN","-c","android.intent.category.LAUNCHER","-f","0x18000000","-n",component};
    }
    static String displaySection(String dump,int id) {
        Matcher m=Pattern.compile("(?m)^\\s*Display #([0-9]+)[^\\n]*").matcher(dump);int start=-1;
        while(m.find()){if(start>=0)return dump.substring(start,m.start());if(Integer.parseInt(m.group(1))==id)start=m.start();}
        return start<0?"":dump.substring(start);
    }
    static boolean packageOnDisplay(String dump,int id,String pkg){return displaySection(dump,id).contains(" "+pkg+"/");}
    static String resumed(String dump,int id){Matcher m=Pattern.compile("(?:mResumedActivity:|topResumedActivity=)[^\\n]*? ([a-zA-Z0-9_.]+/[a-zA-Z0-9_.$]+)").matcher(displaySection(dump,id));return m.find()?m.group(1):"";}
    void input(int id,String... args)throws Exception {List<String> a=new ArrayList<>(List.of("/system/bin/input","-d",String.valueOf(id)));a.addAll(List.of(args));run(a.toArray(new String[0]));}
    void shutdown(){streams.shutdownNow();}
}
