package cn.oxfactory.mobile.preview

import android.app.Activity
import android.content.*
import android.graphics.Bitmap
import android.net.Uri
import android.os.Bundle
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.*
import androidx.core.view.WindowCompat
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import kotlinx.coroutines.*
import java.net.URI

internal fun openViewer(ctx:Context,value:String,image:Boolean=false,source:ViewerSource?=null):Boolean {
    if(viewerTarget(value,image).kind==ViewerKind.UNSUPPORTED) {
        Toast.makeText(ctx,"不支持这种链接",Toast.LENGTH_SHORT).show();return false
    }
    val intent=Intent(ctx,DocumentViewerActivity::class.java).putExtra("target",value).putExtra("image",image)
    if(source!=null)intent.putExtra("account",source.account).putExtra("device",source.device).putExtra("worker",source.worker).putExtra("project",source.project).putExtra("document",source.document)
    var owner=ctx
    while(owner is ContextWrapper && owner !is Activity && owner.baseContext!==owner)owner=owner.baseContext
    if(owner !is Activity)intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    return runCatching{ctx.startActivity(intent);true}.getOrElse{Toast.makeText(ctx,"无法打开查看器",Toast.LENGTH_SHORT).show();false}
}
private fun systemBrowser(ctx:Context,url:String){
    if(!safeWebLink(url))return
    runCatching{ctx.startActivity(Intent(Intent.ACTION_VIEW,Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))}
        .onFailure{Toast.makeText(ctx,"没有可用的浏览器",Toast.LENGTH_SHORT).show()}
}
class DocumentViewerActivity:ComponentActivity() {
    override fun onCreate(savedInstanceState:Bundle?){
        super.onCreate(savedInstanceState)
        val target=viewerTarget(intent.getStringExtra("target").orEmpty(),intent.getBooleanExtra("image",false))
        if(target.kind==ViewerKind.UNSUPPORTED){finish();return}
        val source=ViewerSource(intent.getStringExtra("account").orEmpty(),intent.getStringExtra("device").orEmpty(),
            intent.getStringExtra("worker").orEmpty(),intent.getStringExtra("project").orEmpty(),intent.getStringExtra("document").orEmpty())
        val repo=(application as OxApplication).repository
        WindowCompat.setDecorFitsSystemWindows(window,false)
        setContent {val s by repo.state.collectAsStateWithLifecycle()
            FactoryTheme(s.theme) {ViewerPage(target,source,repo,s){finish()}}
        }
    }
}
@Composable private fun ViewerPage(target:ViewerTarget,source:ViewerSource,repo:HubRepository,s:HubUiState,close:()->Unit) {
    val ctx=LocalContext.current
    var web by remember{mutableStateOf<WebView?>(null)};var history by remember{mutableStateOf(false)}
    var url by remember {mutableStateOf(target.value)};var pageTitle by remember {mutableStateOf("")}
    var reload by remember{mutableIntStateOf(0)}; var waiting by remember{mutableStateOf(true)}
    var failure by remember{mutableStateOf("")};var bitmap by remember {mutableStateOf<Bitmap?>(null)}
    var original by remember(target){mutableStateOf<OriginalImage?>(null)}
    var doc by remember {mutableStateOf<String?>(null)};var docProject by remember {mutableStateOf("")};var docRef by remember {mutableStateOf("")}
    val online=target.kind in setOf(ViewerKind.WEB,ViewerKind.IMAGE)
    val privateOk=source.device.isNotBlank() && source.account.isNotBlank() && source.account==s.account && s.selected==source.device
    val privateNeeded=target.kind in setOf(ViewerKind.LOCAL,ViewerKind.ATTACHMENT)
    val host=if(online)runCatching {URI(url).host}.getOrNull().orEmpty() else ""
    val title=when(target.kind){ViewerKind.IMAGE,ViewerKind.ATTACHMENT->"图片";ViewerKind.WEB->pageTitle.ifBlank{host}
        else->target.value.replace('\\','/').substringAfterLast('/').take(160).ifBlank{"文件"}}
    val back:()->Unit={if(web?.canGoBack()==true){failure="";web?.goBack()}else close()}
    BackHandler(onBack=back)
    LaunchedEffect(target,reload,privateOk) {
        if(target.kind==ViewerKind.WEB)return@LaunchedEffect
        waiting=true;failure="";bitmap=null;doc=null;original=null
        try {
            when(target.kind){
                ViewerKind.IMAGE->bitmap=ViewerImages.bitmap(ctx.applicationContext,target.value,false)
                ViewerKind.ATTACHMENT->{
                    require(privateOk && source.worker.isNotBlank())
                    val (file,mime)=repo.readImage(source.worker,target.value,source.device)
                    original=OriginalImage(file,"牛马工厂图片",mime)
                    bitmap=withContext(Dispatchers.IO){DecodedImages.decode(file,2048)}
                }
                ViewerKind.LOCAL->{
                    if(privateOk && target.value.endsWith(".md",true)){
                        val candidate=source.project.ifBlank{
                            s.device?.snapshot?.arr("projects")?.objects()?.filter{
                                it.arr("members").objects().any {m->m.str("worker")==source.worker}
                            }?.singleOrNull()?.str("id").orEmpty()
                        }
                        if(candidate.isNotBlank()){
                            val ref=if(source.project.isNotBlank()&&source.document.isBlank())target.value else {
                                val project=repo.project(candidate,source.device).obj("project")
                                check(project.str("id")==candidate)
                                val refs=(listOfNotNull(project.optJSONObject("truth"))+project.arr("links").objects()).map{it.str("ref")}
                                registeredDocument(target.value,source.document,refs) ?: error("未共享")
                            }
                            val result=repo.projectDoc(candidate,ref,source.device)
                            check(result.str("ref")==ref && result.str("projectId")==candidate)
                            doc=result.str("content");docProject=candidate;docRef=ref
                        }
                    }
                    if(doc==null)failure="这是电脑上的文件。请将它作为附件发送，或分享可访问的网址。"
                }
                else->Unit
            }
        }catch(e:CancellationException){throw e}
        catch(_:Exception){failure=when(target.kind){
            ViewerKind.ATTACHMENT->"无法读取这张附件。请确认原设备已连接，且当前会话有权查看。"
            ViewerKind.LOCAL->"这份文件尚未共享，或原设备不可用。"
            else->"图片未能载入，请重试或用浏览器打开。"}}
        finally {waiting=false}
    }
    Column(Modifier.fillMaxSize().background(fc.canvas).safeDrawingPadding()) {
        Row(Modifier.fillMaxWidth().background(fc.paper).height(52.dp),verticalAlignment=Alignment.CenterVertically){
            IconButton(back){Icon(Icons.Outlined.ArrowBack,"返回")}
            Column(Modifier.weight(1f)){
                Text(title,maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.ink,style=MaterialTheme.typography.titleMedium)
                if(host.isNotBlank()&&host!=title)Text(host,maxLines=1,overflow=TextOverflow.Ellipsis,color=fc.secondary,style=MaterialTheme.typography.labelSmall)
            }
            if(target.kind==ViewerKind.ATTACHMENT && privateOk)SaveOriginalButton(original)
            if(online){
                IconButton({if(target.kind==ViewerKind.WEB && web!=null){failure="";waiting=true;web?.reload()}else reload++}){Icon(Icons.Outlined.Refresh,"刷新")}
                IconButton({systemBrowser(ctx,url)}){Icon(Icons.Outlined.OpenInBrowser,"在浏览器打开")}
            }
            if(history)IconButton(close){Icon(Icons.Outlined.Close,"回到会话")}
        }
        Box(Modifier.weight(1f).fillMaxWidth().clipToBounds(),contentAlignment=Alignment.Center){
            if(target.kind==ViewerKind.WEB && remember(reload){runCatching{WebView.getCurrentWebViewPackage()!=null}.getOrDefault(false)}){
                key(reload){ViewerWebPage(target.value,{web=it},{newUrl,canGoBack->url=newUrl;history=canGoBack},
                    {pageTitle=it},{busy->waiting=busy;if(busy)failure=""},{failure=it;waiting=false})}
            } else if(target.kind==ViewerKind.WEB) {
                LaunchedEffect(reload){waiting=false;failure="系统网页组件不可用，请用浏览器打开。"}
            }
            val picture=bitmap
            if(picture!=null && (!privateNeeded||privateOk))ZoomedPicture(picture)
            if(doc!=null && privateOk)Box(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)){
                NativeMarkdown(doc.orEmpty(),Modifier.fillMaxWidth(),s.chatFont,source.copy(project=docProject,document=docRef))
            }
            if(failure.isNotBlank())Column(Modifier.fillMaxSize().background(fc.canvas).padding(horizontal=22.dp),
                verticalArrangement=Arrangement.Center,horizontalAlignment=Alignment.CenterHorizontally){
                Text(failure,color=fc.secondary)
                if(target.kind==ViewerKind.LOCAL)SelectionContainer{Text(target.value,Modifier.padding(top=10.dp),style=MaterialTheme.typography.bodySmall)}
                if(target.kind!=ViewerKind.LOCAL || target.value.endsWith(".md",true))
                    TextButton({if(target.kind==ViewerKind.WEB&&web!=null){failure="";waiting=true;web?.reload()}else reload++}){Text("重试")}
            }
            if(waiting && target.kind==ViewerKind.WEB)LinearProgressIndicator(Modifier.align(Alignment.TopCenter).fillMaxWidth())
            else if(waiting)CircularProgressIndicator()
        }
    }
}
@Composable private fun ZoomedPicture(bitmap:Bitmap){
    var scale by remember(bitmap){mutableFloatStateOf(1f)};var offset by remember(bitmap){mutableStateOf(Offset.Zero)}
    var size by remember {mutableStateOf(IntSize.Zero)}
    Image(bitmap.asImageBitmap(),"图片预览",Modifier.fillMaxSize().background(Color(0xff191b1e)).onSizeChanged{size=it}
        .pointerInput(bitmap){detectTapGestures(onDoubleTap={scale=if(scale>1f)1f else 2.5f;offset=Offset.Zero})}
        .pointerInput(bitmap,size){detectTransformGestures{_,pan,zoom,_->
            scale=(scale*zoom).coerceIn(1f,6f);val fit=minOf(size.width.toFloat()/bitmap.width,size.height.toFloat()/bitmap.height)
            val x=maxOf(0f,(bitmap.width*fit*scale-size.width)/2);val y=maxOf(0f,(bitmap.height*fit*scale-size.height)/2)
            offset=Offset((offset.x+pan.x).coerceIn(-x,x),(offset.y+pan.y).coerceIn(-y,y))
        }}.graphicsLayer{scaleX=scale;scaleY=scale;translationX=offset.x;translationY=offset.y},contentScale=ContentScale.Fit)
}
