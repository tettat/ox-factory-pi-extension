package cn.oxfactory.controlprobe;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Binder;
import android.os.Process;
import android.os.SystemClock;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.*;
import java.util.concurrent.*;

/** Local proof only. Fixed test-app foreground, short lease, no network listener.
 * Shizuku transports this Binder only after its own ordinary permission prompt. */
public final class ControlUserService extends IControlProbe.Stub {
    private final int ownerUid;
    private volatile long leaseUntil;
    private final Map<String,String> seen=new HashMap<>();
    private final Map<String,String> receipts=new HashMap<>();
    private final ExecutorService io=Executors.newCachedThreadPool(r->{Thread t=new Thread(r,"bounded-control-io");t.setDaemon(true);return t;});
    public ControlUserService(Context context)throws Exception{
        if(Process.myUid()!=2000)throw new SecurityException("ADB_SHELL_REQUIRED");
        ownerUid=context.getPackageManager().getApplicationInfo(ControlPolicy.PACKAGE,0).uid;
        if(ownerUid<10000)throw new SecurityException("APP_UID_REQUIRED");
    }
    private void caller(){if(Binder.getCallingUid()!=ownerUid)throw new SecurityException("CALLER_DENIED");}
    @Override public String status(){caller();try{return new JSONObject().put("uid",Process.myUid()).put("ownerUid",ownerUid).put("pid",Process.myPid()).put("leaseActive",SystemClock.elapsedRealtime()<leaseUntil).put("networkListener",false).toString();}catch(Exception e){throw new IllegalStateException(e);}}
    @Override public void openLease(int seconds){caller();if(seconds<1||seconds>120)throw new IllegalArgumentException("BAD_LEASE");leaseUntil=SystemClock.elapsedRealtime()+seconds*1000L;}
    @Override public void closeLease(){caller();leaseUntil=0;}
    private void guard()throws Exception{
        caller();if(SystemClock.elapsedRealtime()>=leaseUntil)throw new SecurityException("LEASE_CLOSED");
        if(!ControlPolicy.ownForeground(new String(run(1000000,"/system/bin/dumpsys","activity","activities"),StandardCharsets.UTF_8)))throw new SecurityException("TEST_APP_NOT_FOREGROUND");
    }
    @Override public synchronized String execute(String raw){
        caller();boolean reserved=false;String id="";
        try{
            if(raw==null||raw.length()>2048)throw new IllegalArgumentException("TOO_LARGE");
            JSONObject r=new JSONObject(raw);String action=ControlPolicy.validate(r,System.currentTimeMillis());id=r.getString("operationId");guard();
            if(seen.containsKey(id)){
                if(!seen.get(id).equals(raw))throw new IllegalArgumentException("OPERATION_CONFLICT");
                return receipts.getOrDefault(id,new JSONObject().put("ok",false).put("error","UNCERTAIN").put("mayHaveExecuted",true).toString());
            }
            if(seen.size()>=100)throw new IllegalStateException("PROBE_LIMIT");
            seen.put(id,raw);reserved=true;
            switch(action){
                case "tap":run(4096,"/system/bin/input","tap",String.valueOf(r.getInt("x")),String.valueOf(r.getInt("y")));break;
                case "swipe":run(4096,"/system/bin/input","swipe",String.valueOf(r.getInt("x")),String.valueOf(r.getInt("y")),String.valueOf(r.getInt("x2")),String.valueOf(r.getInt("y2")),String.valueOf(r.getInt("durationMs")));break;
                case "back":run(4096,"/system/bin/input","keyevent","KEYCODE_BACK");break;
                default:throw new IllegalArgumentException("UNSUPPORTED_ACTION");
            }
            String result=new JSONObject().put("ok",true).put("action",action).put("uid",Process.myUid()).put("operationId",id).put("state","dispatched").toString();receipts.put(id,result);return result;
        }catch(Exception e){try{
            // This standalone test reports dispatch only. Its own Activity separately
            // verifies the effect; future remote UI must not mistake this for success.
            String code=e instanceof SecurityException?e.getMessage():e instanceof IllegalArgumentException?e.getMessage():"COMMAND_FAILED";
            String result=new JSONObject().put("ok",false).put("error",code).put("mayHaveExecuted",reserved).toString();if(reserved)receipts.put(id,result);return result;
        }catch(Exception ignored){return "{\"ok\":false,\"error\":\"COMMAND_FAILED\"}";}}
    }
    @Override public synchronized byte[] capture(){
        try{
            guard();byte[] png=run(12000000,"/system/bin/screencap","-p");
            BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;BitmapFactory.decodeByteArray(png,0,png.length,bounds);
            if(bounds.outWidth<1||bounds.outHeight<1||(long)bounds.outWidth*bounds.outHeight>32000000)throw new IOException("BAD_IMAGE");
            BitmapFactory.Options opts=new BitmapFactory.Options();opts.inSampleSize=Math.max(1,Math.max(bounds.outWidth,bounds.outHeight)/1200);
            Bitmap bitmap=BitmapFactory.decodeByteArray(png,0,png.length,opts);if(bitmap==null)throw new IOException("BAD_IMAGE");
            int w=bitmap.getWidth(),h=bitmap.getHeight();float scale=Math.min(1f,1000f/Math.max(w,h));Bitmap small=Bitmap.createScaledBitmap(bitmap,Math.max(1,(int)(w*scale)),Math.max(1,(int)(h*scale)),true);
            ByteArrayOutputStream out=new ByteArrayOutputStream();small.compress(Bitmap.CompressFormat.JPEG,65,out);if(small!=bitmap)small.recycle();bitmap.recycle();
            if(out.size()>240000)throw new IOException("IMAGE_TOO_LARGE");return out.toByteArray();
        }catch(Exception e){throw new IllegalStateException("CAPTURE_FAILED",e);}
    }
    private byte[] run(int max,String... argv)throws Exception{
        java.lang.Process p=new ProcessBuilder(argv).start();
        Future<byte[]> out=io.submit(()->readBounded(p.getInputStream(),max));Future<byte[]> err=io.submit(()->readBounded(p.getErrorStream(),4096));
        try{
            if(!p.waitFor(8,TimeUnit.SECONDS))throw new IOException("PROCESS_TIMEOUT");
            byte[] result=out.get(2,TimeUnit.SECONDS),error=err.get(2,TimeUnit.SECONDS);
            if(p.exitValue()!=0||error.length>0)throw new IOException("SYSTEM_REJECTED");return result;
        }finally{if(p.isAlive())p.destroyForcibly();out.cancel(true);err.cancel(true);p.getInputStream().close();p.getErrorStream().close();p.getOutputStream().close();}
    }
    private byte[] readBounded(InputStream input,int max)throws IOException{
        ByteArrayOutputStream out=new ByteArrayOutputStream();byte[] b=new byte[8192];for(int n;(n=input.read(b))>=0;){if(out.size()+n>max)throw new IOException("OUTPUT_TOO_LARGE");out.write(b,0,n);}return out.toByteArray();
    }
    @Override public void destroy(){
        // Shizuku itself invokes the documented destroy transaction on unbind.
        int uid=Binder.getCallingUid();if(uid!=ownerUid&&uid!=2000)throw new SecurityException("CALLER_DENIED");
        leaseUntil=0;io.shutdownNow();System.exit(0);
    }
}
