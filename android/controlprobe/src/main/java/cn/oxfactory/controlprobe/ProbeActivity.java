package cn.oxfactory.controlprobe;

import android.app.Activity;
import android.content.*;
import android.content.pm.PackageManager;
import android.os.*;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.io.*;
import java.util.UUID;
import java.util.concurrent.*;
import rikka.shizuku.Shizuku;

/** No remote endpoint. Only deterministic synthetic UI acceptance on this app. */
public final class ProbeActivity extends Activity {
    private final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService executor=Executors.newSingleThreadExecutor();
    private final JSONObject proof=new JSONObject();
    private IControlProbe controller;
    private TextView status;
    private Button target;
    private ScrollView scroll;
    private volatile int taps,scrollY,backs;
    private boolean testBack;
    private boolean running;
    private final Shizuku.UserServiceArgs args=new Shizuku.UserServiceArgs(new ComponentName(ControlPolicy.PACKAGE,ControlUserService.class.getName())).tag("ox-control-probe-v1").processNameSuffix("control_probe").daemon(false).version(1);
    private final ServiceConnection connection=new ServiceConnection(){
        public void onServiceConnected(ComponentName name,IBinder binder){controller=IControlProbe.Stub.asInterface(binder);show("权限进程已连接，可运行验证");}
        public void onServiceDisconnected(ComponentName name){controller=null;show("权限进程已断开");}
    };
    private final Shizuku.OnRequestPermissionResultListener permission=(request,result)->{if(request==51&&result==PackageManager.PERMISSION_GRANTED)connect();else show("未获授权，未执行控制");};
    private final Shizuku.OnBinderReceivedListener received=()->show("Shizuku 已启动，点击授权连接");
    @Override public void onCreate(Bundle saved){
        super.onCreate(saved);getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        LinearLayout root=new LinearLayout(this);root.setOrientation(1);root.setPadding(24,56,24,30);root.setBackgroundColor(0xfffffaeb);setContentView(root);
        status=new TextView(this);status.setTextSize(20);status.setText("仅本机测试界面；不会操作其他 App");root.addView(status);
        Button connect=new Button(this);connect.setText("授权连接");root.addView(connect);connect.setOnClickListener(v->request());
        Button run=new Button(this);run.setText("运行控制验证");root.addView(run);run.setOnClickListener(v->startProbe());
        Button stop=new Button(this);stop.setText("关闭控制进程");root.addView(stop);stop.setOnClickListener(v->stop());
        target=new Button(this);target.setText("点击计数：0");root.addView(target);target.setOnClickListener(v->{taps++;target.setText("点击计数："+taps);});
        scroll=new ScrollView(this);LinearLayout items=new LinearLayout(this);items.setOrientation(1);for(int i=0;i<50;i++){TextView text=new TextView(this);text.setText("合成测试内容 "+i);text.setTextSize(20);text.setPadding(0,24,0,24);items.addView(text);}scroll.addView(items);root.addView(scroll,new LinearLayout.LayoutParams(-1,0,1));scroll.setOnScrollChangeListener((v,x,y,oldx,oldy)->scrollY=y);
        Shizuku.addRequestPermissionResultListener(permission);Shizuku.addBinderReceivedListenerSticky(received);
    }
    private void request(){try{if(!Shizuku.pingBinder()){show("请先正常启动 Shizuku");return;}if(Shizuku.getUid()!=2000){show("本验证只接受 USB/无线调试 shell 模式");return;}if(Shizuku.checkSelfPermission()==PackageManager.PERMISSION_GRANTED)connect();else if(!Shizuku.shouldShowRequestPermissionRationale())Shizuku.requestPermission(51);else show("授权已拒绝，请在 Shizuku 中手动允许");}catch(Exception e){show("连接不可用："+e.getClass().getSimpleName());}}
    private void connect(){try{Shizuku.bindUserService(args,connection);}catch(Exception e){show("连接失败："+e.getClass().getSimpleName());}}
    private void show(String text){main.post(()->status.setText(text));}
    private void record(String key,Object value)throws Exception{synchronized(proof){proof.put(key,value);try(FileOutputStream f=openFileOutput("proof.json",MODE_PRIVATE)){f.write(proof.toString(2).getBytes(java.nio.charset.StandardCharsets.UTF_8));}}}
    private JSONObject request(String action)throws Exception{return new JSONObject().put("operationId","probe_"+UUID.randomUUID()).put("createdAt",System.currentTimeMillis()).put("action",action);}
    private void startProbe(){
        if(controller==null||running){show("请先连接权限进程");return;}running=true;
        int[] t=new int[2],s=new int[2];target.getLocationOnScreen(t);scroll.getLocationOnScreen(s);int tx=t[0]+target.getWidth()/2,ty=t[1]+target.getHeight()/2,sx=s[0]+scroll.getWidth()/2,sy=s[1]+scroll.getHeight()*3/4,ey=s[1]+scroll.getHeight()/4;
        executor.execute(()->{try{
            record("passed",false);record("stage","starting");record("status",new JSONObject(controller.status()));record("appUid",android.os.Process.myUid());record("transport","Shizuku UserService Binder; no network or Hub");controller.openLease(120);
            int before=taps;JSONObject tap=request("tap").put("x",tx).put("y",ty);String raw=tap.toString();JSONObject first=new JSONObject(controller.execute(raw));record("tapDispatch",first);if(!first.optBoolean("ok"))throw new IOException("TAP_REJECTED");Thread.sleep(700);
            controller.execute(raw);Thread.sleep(400);record("tapDelta",taps-before);if(taps-before!=1)throw new IOException("TAP_EFFECT_OR_DEDUPE_FAILED");
            JSONObject moved=new JSONObject(controller.execute(request("swipe").put("x",sx).put("y",sy).put("x2",sx).put("y2",ey).put("durationMs",400).toString()));record("swipeDispatch",moved);Thread.sleep(1000);record("scrollY",scrollY);if(scrollY<=0)throw new IOException("SWIPE_EFFECT_FAILED");
            byte[] image=controller.capture();try(FileOutputStream f=openFileOutput("screenshot.jpg",MODE_PRIVATE)){f.write(image);}record("screenshotBytes",image.length);
            main.post(()->testBack=true);Thread.sleep(100);int oldBack=backs;JSONObject back=new JSONObject(controller.execute(request("back").toString()));record("backDispatch",back);Thread.sleep(500);record("backDelta",backs-oldBack);if(backs-oldBack!=1)throw new IOException("BACK_EFFECT_FAILED");
            controller.closeLease();JSONObject denied=new JSONObject(controller.execute(request("tap").put("x",tx).put("y",ty).toString()));record("afterClose",denied);if(denied.optBoolean("ok")||!"LEASE_CLOSED".equals(denied.optString("error")))throw new IOException("REVOCATION_FAILED");
            controller.openLease(1);Thread.sleep(1200);JSONObject expired=new JSONObject(controller.execute(request("back").toString()));record("afterExpiry",expired);if(expired.optBoolean("ok")||!"LEASE_CLOSED".equals(expired.optString("error")))throw new IOException("EXPIRY_FAILED");
            controller.openLease(20);main.post(()->startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)));Thread.sleep(800);
            JSONObject wrongScreen=new JSONObject(controller.execute(request("tap").put("x",tx).put("y",ty).toString()));record("wrongForeground",wrongScreen);if(wrongScreen.optBoolean("ok")||!"TEST_APP_NOT_FOREGROUND".equals(wrongScreen.optString("error")))throw new IOException("FOREGROUND_GUARD_FAILED");
            record("passed",true);record("stage","complete");show("验证完成：截图、点击、滑动、返回、去重、关闭拒绝");
        }catch(Exception e){try{record("error",e.getClass().getSimpleName()+":"+e.getMessage());record("stage","failed");}catch(Exception ignored){}show("验证未通过，请查看真实记录");}finally{try{if(controller!=null)controller.closeLease();}catch(Exception ignored){}running=false;}});
    }
    @Override public void onBackPressed(){if(testBack){backs++;testBack=false;show("返回键事件已收到");}else super.onBackPressed();}
    private void stop(){try{if(controller!=null)controller.closeLease();Shizuku.unbindUserService(args,connection,true);}catch(Exception ignored){}controller=null;show("控制已关闭");}
    @Override protected void onDestroy(){stop();Shizuku.removeRequestPermissionResultListener(permission);Shizuku.removeBinderReceivedListener(received);executor.shutdownNow();super.onDestroy();}
}
