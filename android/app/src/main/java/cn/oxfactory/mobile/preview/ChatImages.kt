package cn.oxfactory.mobile.preview

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import androidx.exifinterface.media.ExifInterface
import android.util.LruCache
import androidx.compose.foundation.*
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.detectTransformGestures
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.*
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.unit.*
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.*
import org.json.JSONObject
import java.io.File
import kotlin.math.max
import kotlin.math.min

/** Bounded decoded memory, independent of the 50 MiB original byte limit.
 * Private scoped filenames are the cache keys. Never recycle a bitmap that an
 * on-screen Compose Image may still own. Full-size viewer frames are not cached. */
internal object DecodedImages {
    private val cache=object:LruCache<String,Bitmap>(12*1024*1024) {
        override fun sizeOf(key:String,value:Bitmap)=value.allocationByteCount
    }
    fun clear(){cache.evictAll()}
    fun recalled(displayKey:String)=cache.get(displayKey)
    fun decode(file:File,edge:Int,cacheable:Boolean=true,displayKey:String?=null):Bitmap {
        require(edge in 64..2048&&file.length() in 1..MAX_IMAGE_BYTES) {"图片不可用"}
        val key=displayKey ?: "${file.canonicalPath}:${file.length()}:${file.lastModified()}:$edge"
        if(cacheable&&edge<=768)cache.get(key)?.let {return it}
        val bounds=BitmapFactory.Options().apply {inJustDecodeBounds=true}
        BitmapFactory.decodeFile(file.absolutePath,bounds)
        require(bounds.outWidth>0&&bounds.outHeight>0&&bounds.outWidth.toLong()*bounds.outHeight<=100000000) {"图片尺寸过大或格式无效"}
        val sample=photoSample(bounds.outWidth,bounds.outHeight,edge)
        val options=BitmapFactory.Options().apply {inSampleSize=sample;inPreferredConfig=Bitmap.Config.ARGB_8888}
        val raw=BitmapFactory.decodeFile(file.absolutePath,options) ?: throw IllegalArgumentException("图片无法解码")
        val orientation=runCatching {ExifInterface(file.absolutePath).getAttributeInt(ExifInterface.TAG_ORIENTATION,1)}.getOrDefault(1)
        val matrix=photoOrientation(orientation)
        val bitmap=if(matrix.isIdentity)raw else Bitmap.createBitmap(raw,0,0,raw.width,raw.height,matrix,true).also {if(it!==raw)raw.recycle()}
        if(cacheable&&edge<=768)cache.put(key,bitmap)
        return bitmap
    }
}

private data class ImageVisual(val bitmap:Bitmap?=null,val error:String="",val loading:Boolean=true)
private data class ImageViewerContent(val preview:Bitmap,val load:suspend ()->OriginalImage)
private val LocalImageViewer=staticCompositionLocalOf<((ImageViewerContent)->Unit)?> {null}

/** Own the viewer above lazy rows: a delivery becoming a persisted message,
 * a background refresh or recycling a row must not dismiss the open picture. */
@Composable internal fun ChatImageHost(account:String,content:@Composable ()->Unit) {
    var target by remember(account) {mutableStateOf<ImageViewerContent?>(null)}
    CompositionLocalProvider(LocalImageViewer provides {target=it}) {content()}
    target?.let {current->key(current){ChatImageViewer(current.preview,onClose={target=null},loadOriginal=current.load)}}
}

@OptIn(ExperimentalFoundationApi::class)
@Composable internal fun InlineChatImage(repo:HubRepository,s:HubUiState,worker:String,modifier:Modifier=Modifier,device:String=s.selected,
    attachment:JSONObject?=null,local:LocalAttachment?=null,compact:Boolean=false,onQueueLongClick:(()->Unit)?=null) {
    val id=attachment?.str("id") ?: local?.id.orEmpty()
    var retry by remember(s.account,device,worker,id){mutableIntStateOf(0)}
    var open by remember(s.account,device,worker,id){mutableStateOf(false)}
    val latestLoader by rememberUpdatedState<suspend ()->Pair<File,String>>({
        if(local!=null)File(local.path) to local.mime else repo.readImagePreview(worker,checkNotNull(attachment),device,allowOriginal=retry>0)
    })
    val edge=if(compact)256 else 768
    // A cell that scrolls back on screen should not re-open/hash a verified 50 MiB
    // file just to re-display a resident thumbnail. Keep the original-file checks
    // for full view and export. No bitmap crosses account, device or cache reset.
    val displayKey=remember(s.account,s.sessionId,device,worker,id,attachment?.str("sha256"),s.imageCacheVersion,edge){
        if(local!=null || id.isBlank())null else "chat:"+imageCacheKey(s.account,device,worker,id)+":${s.sessionId}:${s.imageCacheVersion}:$edge:"+attachment?.str("sha256").orEmpty()
    }
    val visual by key(s.account,s.sessionId,device,worker,id,s.imageCacheVersion,edge,displayKey){produceState(ImageVisual(),retry) {
        val ready=displayKey?.let(DecodedImages::recalled)
        if(ready!=null){value=ImageVisual(ready,loading=false);return@produceState}
        value=ImageVisual()
        try {val bitmap=withContext(Dispatchers.IO){DecodedImages.decode(latestLoader().first,edge,displayKey=displayKey)};value=ImageVisual(bitmap,loading=false)}
        catch(e:CancellationException){throw e}
        catch(e:Exception){value=ImageVisual(error=safeError(e),loading=false)}
    }}
    val bitmap=visual.bitmap
    val viewer=LocalImageViewer.current
    val original:suspend ()->OriginalImage = {
        require(repo.state.value.account==s.account) {"账号已切换"}
        if(local!=null)OriginalImage(File(local.path),local.name,local.mime) else {
            val a=checkNotNull(attachment);val (file,mime)=repo.readImage(worker,a.str("id"),device,s.account)
            OriginalImage(file,a.str("name"),mime)
        }
    }
    val ratio=bitmap?.let {it.width.toFloat()/it.height} ?: 1.5f
    val width=if(ratio<1f)(240f*ratio).coerceAtLeast(88f) else 280f
    val height=(width/ratio).coerceIn(80f,260f)
    val label=if(bitmap!=null)"查看图片" else if(visual.loading)"正在加载图片" else "重试，读取原图"
    val onImageClick:()->Unit={if(bitmap==null){if(!visual.loading)retry++} else if(viewer!=null)viewer(ImageViewerContent(bitmap,original)) else open=true}
    val gesture=if(onQueueLongClick==null) Modifier.clickable(enabled=bitmap!=null||!visual.loading,onClickLabel=label,onClick=onImageClick)
        else Modifier.combinedClickable(onClickLabel=label,onClick=onImageClick,onLongClickLabel="排队消息操作",onLongClick=onQueueLongClick)
    Box(modifier.width(width.dp).height(height.dp).clip(RoundedCornerShape(12.dp)).background(fc.line).then(gesture),contentAlignment=Alignment.Center) {
        if(bitmap!=null)Image(bitmap.asImageBitmap(),"查看图片",Modifier.fillMaxSize(),contentScale=if(compact)ContentScale.Crop else ContentScale.Fit)
        else Box(Modifier.fillMaxSize(),contentAlignment=Alignment.Center) {
            if(visual.loading)CircularProgressIndicator(Modifier.size(24.dp),strokeWidth=2.dp)
            else Column(horizontalAlignment=Alignment.CenterHorizontally) {
                Icon(Icons.Outlined.BrokenImage,"图片暂未加载",tint=fc.secondary)
                Text("点按重试",style=MaterialTheme.typography.bodySmall,color=fc.secondary)
            }
        }
    }
    if(open&&bitmap!=null)ChatImageViewer(bitmap,onClose={open=false},loadOriginal=original)
}

@Composable internal fun SelectedImage(repo:HubRepository,s:HubUiState,worker:String,file:LocalAttachment) {
    val upload=s.imageUploads.find {it.device==s.selected&&it.worker==worker&&it.file.id==file.id}
    Column(Modifier.width(92.dp).padding(vertical=6.dp),horizontalAlignment=Alignment.CenterHorizontally) {
        Box {
            InlineChatImage(repo,s,worker,local=file,modifier=Modifier.size(92.dp),compact=true)
            IconButton({repo.removeAttachment(worker,file.id)},Modifier.align(Alignment.TopEnd).size(30.dp).background(fc.paper.copy(alpha=.9f),RoundedCornerShape(15.dp))) {
                Icon(Icons.Outlined.Close,"移除图片",Modifier.size(16.dp),fc.ink)
            }
        }
        if(upload?.phase=="uploading")LinearProgressIndicator(progress={(upload.sent.toFloat()/file.size).coerceIn(0f,1f)},modifier=Modifier.fillMaxWidth().height(2.dp))
        Text(imageUploadLabel(upload),style=MaterialTheme.typography.labelSmall,color=if(upload?.phase=="failed")fc.danger else fc.secondary,
            modifier=Modifier.padding(top=4.dp).clickable(enabled=upload?.phase in listOf("failed","paused")){repo.retryImageUpload(worker,file.id)})
    }
}

@Composable private fun ChatImageViewer(preview:Bitmap,onClose:()->Unit,loadOriginal:suspend ()->OriginalImage) {
    var scale by remember {mutableFloatStateOf(1f)};var offset by remember {mutableStateOf(Offset.Zero)}
    var viewport by remember {mutableStateOf(IntSize.Zero)};var retry by remember {mutableIntStateOf(0)}
    val latestLoader by rememberUpdatedState(loadOriginal)
    var image by remember {mutableStateOf(ImageVisual(preview))}
    var source by remember {mutableStateOf<OriginalImage?>(null)}
    LaunchedEffect(retry) {
        image=ImageVisual(preview);source=null
        try {val src=latestLoader();source=src
            val bitmap=withContext(Dispatchers.IO){DecodedImages.decode(src.file,2048)};image=ImageVisual(bitmap,loading=false)}
        catch(e:CancellationException){throw e}
        catch(e:Exception){image=ImageVisual(preview,safeError(e),loading=false)}
    }
    Dialog(onDismissRequest=onClose,properties=DialogProperties(usePlatformDefaultWidth=false)) {
        Box(Modifier.fillMaxSize().background(Color(0xFF17191B)).onSizeChanged {viewport=it}) {
            val bitmap=image.bitmap ?: preview
            Image(bitmap.asImageBitmap(),"图片预览",modifier=Modifier.fillMaxSize()
                .pointerInput(Unit){detectTapGestures(onDoubleTap={scale=if(scale>1f)1f else 2.5f;offset=Offset.Zero})}
                .pointerInput(bitmap,viewport){detectTransformGestures {_,pan,zoom,_->
                    scale=(scale*zoom).coerceIn(1f,5f)
                    val fit=min(viewport.width.toFloat()/bitmap.width,viewport.height.toFloat()/bitmap.height)
                    val maxX=max(0f,(bitmap.width*fit*scale-viewport.width)/2);val maxY=max(0f,(bitmap.height*fit*scale-viewport.height)/2)
                    offset=Offset((offset.x+pan.x).coerceIn(-maxX,maxX),(offset.y+pan.y).coerceIn(-maxY,maxY))
                }}.graphicsLayer {scaleX=scale;scaleY=scale;translationX=offset.x;translationY=offset.y},contentScale=ContentScale.Fit)
            Row(Modifier.align(Alignment.TopEnd).statusBarsPadding().padding(8.dp).background(Color.Black.copy(alpha=.45f),RoundedCornerShape(24.dp))) {
                SaveOriginalButton(source,tint=Color.White)
                IconButton(onClose) {Icon(Icons.Outlined.Close,"关闭图片",tint=Color.White)}
            }
            if(image.loading)LinearProgressIndicator(Modifier.align(Alignment.BottomCenter).navigationBarsPadding().fillMaxWidth())
            if(image.error.isNotBlank())TextButton({retry++},Modifier.align(Alignment.BottomCenter).navigationBarsPadding()) {Text("重试原图",color=Color.White)}
        }
    }
}
