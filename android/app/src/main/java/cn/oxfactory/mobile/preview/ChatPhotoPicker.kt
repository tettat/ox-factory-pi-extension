package cn.oxfactory.mobile.preview

import android.app.Activity
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.net.Uri
import android.content.ContentUris
import android.provider.MediaStore
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.*
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.*
import androidx.compose.foundation.lazy.grid.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import kotlinx.coroutines.CancellationException

/** No photo query until the user grants access. The system Files path remains
 * usable for cloud sources, limited access and users who decline library access. */
@Composable internal fun ChatPhotoPicker(remaining:Int, onClose:()->Unit, onFiles:()->Unit, onAdd:(List<Uri>)->Unit) {
    val context=LocalContext.current
    val owner=LocalLifecycleOwner.current
    var access by remember {mutableStateOf(photoAccess(context))}
    var asked by rememberSaveable {mutableStateOf(false)}
    var revision by remember {mutableIntStateOf(0)}
    var selected by rememberSaveable {mutableStateOf(longArrayOf())}
    var albumsOpen by remember {mutableStateOf(false)}
    var album by rememberSaveable {mutableStateOf<Long?>(null)}
    var albumName by rememberSaveable {mutableStateOf("最近照片")}
    val request=rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()){
        asked=true;access=photoAccess(context);revision++;selected=longArrayOf()
    }
    DisposableEffect(owner,context){
        val obs=LifecycleEventObserver {_,event->if(event==Lifecycle.Event.ON_RESUME){
            val current=photoAccess(context)
            if(current!=access||current==PhotoAccess.LIMITED){access=current;revision++;selected=longArrayOf()}
        }}
        owner.lifecycle.addObserver(obs);onDispose {owner.lifecycle.removeObserver(obs)}
    }
    val gallery=remember(access,revision){ConversationGallery(context.applicationContext.contentResolver)}
    Dialog(onDismissRequest={if(albumsOpen)albumsOpen=false else onClose()},properties=DialogProperties(usePlatformDefaultWidth=false)) {
        Surface(modifier=Modifier.fillMaxSize(),color=fc.paper) {
            Column(Modifier.fillMaxSize().systemBarsPadding()){
                Row(Modifier.fillMaxWidth().padding(horizontal=6.dp).height(55.dp),verticalAlignment=Alignment.CenterVertically){
                    IconButton(onClick={if(albumsOpen)albumsOpen=false else onClose()}){Icon(if(albumsOpen)Icons.Outlined.ArrowBack else Icons.Outlined.Close,"返回")}
                    Row(Modifier.weight(1f).clip(RoundedCornerShape(12.dp)).clickable(enabled=access!=PhotoAccess.NONE){albumsOpen=!albumsOpen}.padding(vertical=10.dp),verticalAlignment=Alignment.CenterVertically){
                        Text(if(albumsOpen)"相册" else albumName,maxLines=1,overflow=TextOverflow.Ellipsis,modifier=Modifier.weight(1f,fill=false),style=MaterialTheme.typography.titleMedium)
                        if(access!=PhotoAccess.NONE)Icon(if(albumsOpen)Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore,"切换相册",Modifier.size(22.dp))
                    }
                    IconButton(onClick=onFiles){Icon(Icons.Outlined.FolderOpen,"从系统文件选择")}
                }
                if(access==PhotoAccess.NONE) {
                    Column(Modifier.fillMaxWidth().weight(1f).padding(24.dp),verticalArrangement=Arrangement.Center,horizontalAlignment=Alignment.CenterHorizontally){
                        Icon(Icons.Outlined.PhotoLibrary,null,Modifier.size(44.dp),tint=fc.accent)
                        Text("选择要发送的照片",Modifier.padding(vertical=16.dp),style=MaterialTheme.typography.titleMedium)
                        val activity=remember(context){generateSequence<Context>(context){(it as? ContextWrapper)?.baseContext}.filterIsInstance<Activity>().firstOrNull()}
                        val settings=asked && activity!=null && !activity.shouldShowRequestPermissionRationale(galleryPermissions().first())
                        Button(onClick={
                            if(settings)context.startActivity(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,Uri.parse("package:"+context.packageName)))
                            else request.launch(galleryPermissions())
                        }){Text(if(settings)"在设置中允许访问" else "允许访问相册")}
                        TextButton(onClick=onFiles){Text("从系统文件选择")}
                    }
                } else {
                    if(albumsOpen) AlbumList(gallery,Modifier.weight(1f)){id,name->album=id;albumName=name;albumsOpen=false}
                    else key(gallery,album){ PhotoGrid(gallery,album,selected.toList(),remaining,Modifier.weight(1f)){id->
                        selected=togglePhoto(selected.toList(),id,remaining).toLongArray()
                    } }
                    Row(Modifier.fillMaxWidth().heightIn(min=62.dp).padding(horizontal=16.dp,vertical=6.dp),verticalAlignment=Alignment.CenterVertically){
                        if(access==PhotoAccess.LIMITED) TextButton(onClick={request.launch(galleryPermissions())}){Text("管理可见照片")}
                        Spacer(Modifier.weight(1f))
                        Button(onClick={onAdd(selected.map {ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,it)})},enabled=selected.isNotEmpty()&&selected.size<=remaining){
                            Text(if(selected.isEmpty())"添加" else "添加 ${selected.size} 张")
                        }
                    }
                }
            }
        }
    }
}

@Composable private fun AlbumList(gallery:ConversationGallery,modifier:Modifier, choose:(Long?,String)->Unit) {
    var albums by remember(gallery){mutableStateOf<List<PhotoAlbum>?>(null)}
    var failed by remember(gallery){mutableStateOf(false)};var retry by remember {mutableIntStateOf(0)}
    LaunchedEffect(gallery,retry){
        failed=false;try{albums=gallery.albums()}catch(e:CancellationException){throw e}catch(_:Exception){failed=true}
    }
    LazyColumn(modifier.fillMaxWidth()){
        item {Text("最近照片",Modifier.fillMaxWidth().clickable{choose(null,"最近照片")}.padding(16.dp),style=MaterialTheme.typography.titleSmall)}
        items(albums.orEmpty(),key={it.id}){a->Row(Modifier.fillMaxWidth().clickable{choose(a.id,a.name)}.padding(16.dp),verticalAlignment=Alignment.CenterVertically){
            Icon(Icons.Outlined.Folder,null,tint=fc.secondary);Spacer(Modifier.width(12.dp));Text(a.name,Modifier.weight(1f),maxLines=1,overflow=TextOverflow.Ellipsis)
            Text(a.count.toString(),color=fc.secondary,style=MaterialTheme.typography.bodySmall)
        }}
        if(failed)item {TextButton({retry++}){Text("重新读取相册")}}
    }
}

@Composable private fun PhotoGrid(gallery:ConversationGallery, album:Long?, chosen:List<Long>,remaining:Int,modifier:Modifier, toggle:(Long)->Unit){
    var rows by remember {mutableStateOf(emptyList<GalleryPhoto>())}
    val seen=remember {HashSet<Long>()}
    var cursor by remember {mutableStateOf<GalleryPhoto?>(null)}
    var more by remember {mutableStateOf(true)}
    var failed by remember {mutableStateOf(false)}
    var loading by remember {mutableStateOf(true)}
    var retry by remember {mutableIntStateOf(0)}
    LaunchedEffect(cursor,retry){
        loading=true;failed=false
        try {
            val page=gallery.page(album,cursor)
            if(cursor==null)seen.clear()
            val extra=page.photos.filter {seen.add(it.id)}
            rows=if(cursor==null) extra else rows+extra
            more=page.more&&extra.isNotEmpty()
        }catch(e:CancellationException){throw e}catch(_:Exception){failed=true}
        finally{loading=false}
    }
    val grid=rememberLazyGridState()
    val nearEnd by remember {derivedStateOf {
        rows.isNotEmpty()&&(grid.layoutInfo.visibleItemsInfo.lastOrNull()?.index ?: -1)>=rows.lastIndex-12
    }}
    LaunchedEffect(nearEnd,rows.size,more,failed,loading){if(nearEnd&&more&&!failed&&!loading)cursor=rows.last()}
    if(rows.isEmpty()) Box(modifier.fillMaxWidth(),contentAlignment=Alignment.Center){
        when {loading->CircularProgressIndicator(Modifier.size(24.dp));failed->TextButton({retry++}){Text("重新读取照片")};else->Text("暂无照片",color=fc.secondary)}
    } else LazyVerticalGrid(GridCells.Adaptive(82.dp),state=grid,modifier=modifier.fillMaxWidth(),contentPadding=PaddingValues(4.dp),horizontalArrangement=Arrangement.spacedBy(3.dp),verticalArrangement=Arrangement.spacedBy(3.dp)){
        items(rows,key={it.id}){p->
            val index=chosen.indexOf(p.id)
            GalleryTile(gallery,p,index,index>=0||chosen.size<remaining){toggle(p.id)}
        }
        if(failed)item(span={GridItemSpan(maxLineSpan)}){TextButton({retry++}){Text("重试加载更多")}}
    }
}

@Composable private fun GalleryTile(gallery:ConversationGallery,p:GalleryPhoto,index:Int,enabled:Boolean,toggle:()->Unit) {
    BoxWithConstraints(Modifier.fillMaxWidth().aspectRatio(1f).background(fc.line).clickable(enabled=enabled,onClick=toggle).semantics{
        contentDescription=if(index>=0)"已选照片，第 ${index+1} 张" else "选择照片"
    }){
        val px=with(LocalDensity.current){((maxWidth.roundToPx()+31)/32*32).coerceIn(64,512)}
        val mem=remember(gallery,p,px){gallery.cached(p,px)}
        var image by remember(gallery,p,px){mutableStateOf(mem)}
        var error by remember(gallery,p,px){mutableStateOf(false)}
        LaunchedEffect(gallery,p,px){ if(image==null)try {image=gallery.thumb(p,px)}catch(e:CancellationException){throw e}catch(_:Exception){error=true} }
        image?.let {Image(it.asImageBitmap(),null,Modifier.fillMaxSize(),contentScale=ContentScale.Crop)}
        if(error)Icon(Icons.Outlined.Image,null,Modifier.align(Alignment.Center),tint=fc.secondary)
        if(index>=0)Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha=.16f)))
        Box(Modifier.align(Alignment.TopEnd).padding(5.dp).size(23.dp).clip(CircleShape)
            .background(if(index>=0) WarmYellow else Color.Black.copy(alpha=.22f)).border(1.dp,if(index>=0) WarmYellow else Color.White,CircleShape),contentAlignment=Alignment.Center){
            if(index>=0)Text((index+1).toString(),style=MaterialTheme.typography.labelMedium,color=fc.ink)
        }
    }
}
