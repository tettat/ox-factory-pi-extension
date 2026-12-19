package cn.oxfactory.mobile.preview

import android.content.ContentResolver
import android.content.ContentValues
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import android.widget.Toast
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.annotation.RequiresApi
import androidx.compose.foundation.layout.size
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.*
import java.io.File
import java.io.OutputStream

internal data class OriginalImage(val file:File,val name:String,val mime:String) {
    fun displayName():String {
        val ext=when(mime) {"image/png"->"png";"image/jpeg"->"jpg";"image/webp"->"webp";"image/gif"->"gif";else->error("不支持的图片格式")}
        val leaf=name.replace('\\','/').substringAfterLast('/').substringBeforeLast('.')
        val stem=leaf.replace(Regex("""[\p{Cntrl}<>:"|?*]"""),"_").trim(' ','.').take(64).ifBlank{"牛马工厂图片"}
        return "$stem.$ext"
    }
    suspend fun copyOriginal(out:OutputStream) {
        val size=file.length()
        require(size in 1..MAX_IMAGE_BYTES) {"原图不可用"}
        file.inputStream().buffered().use {input->
            val buf=ByteArray(64*1024);var count=0L
            while(true){
                currentCoroutineContext().ensureActive()
                val n=input.read(buf);if(n<0)break
                count+=n;check(count<=size);out.write(buf,0,n)
            }
            check(count==size) {"原图不完整"}
        }
    }
}

@RequiresApi(29)
internal suspend fun saveOriginalToAlbum(resolver:ContentResolver,src:OriginalImage)=withContext(Dispatchers.IO) {
    val values=ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME,src.displayName())
        put(MediaStore.MediaColumns.MIME_TYPE,src.mime)
        put(MediaStore.MediaColumns.RELATIVE_PATH,Environment.DIRECTORY_PICTURES+"/牛马工厂")
        put(MediaStore.MediaColumns.IS_PENDING,1)
    }
    val uri=resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI,values) ?: error("不能写入相册")
    try {
        checkNotNull(resolver.openOutputStream(uri,"w")).use {src.copyOriginal(it)}
        currentCoroutineContext().ensureActive()
        values.clear();values.put(MediaStore.MediaColumns.IS_PENDING,0)
        check(resolver.update(uri,values,null,null)==1)
        uri
    } catch(e:Throwable) {
        // Only roll back the entry just created by us, not existing user photos.
        runCatching{resolver.delete(uri,null,null)};throw e
    }
}

@Composable internal fun SaveOriginalButton(source:OriginalImage?,modifier:Modifier=Modifier,tint:Color=LocalContentColor.current) {
    val ctx=LocalContext.current;val scope=rememberCoroutineScope()
    var saving by remember(source){mutableStateOf(false)};var saved by remember(source){mutableStateOf(false)}
    val error={Toast.makeText(ctx,"未能保存，请检查剩余空间后重试",Toast.LENGTH_SHORT).show()}
    val picker=rememberLauncherForActivityResult(ActivityResultContracts.CreateDocument(source?.mime ?: "image/*")){uri->
        val src=source
        if(uri==null||src==null)saving=false else scope.launch {
            try {
                withContext(Dispatchers.IO){checkNotNull(ctx.contentResolver.openOutputStream(uri,"w")).use {src.copyOriginal(it)}}
                saved=true;Toast.makeText(ctx,"原图已保存",Toast.LENGTH_SHORT).show()
            }catch(e:CancellationException){throw e}catch(_:Exception){error()}finally{saving=false}
        }
    }
    IconButton(modifier=modifier,enabled=source!=null&&!saving&&!saved,onClick={
        val src=source
        if(src!=null&&!saving&&!saved){
            saving=true
            if(Build.VERSION.SDK_INT<29)try{picker.launch(src.displayName())}catch(_:Exception){saving=false;error()}
            else scope.launch {
                try {
                    saveOriginalToAlbum(ctx.contentResolver,src);saved=true
                    Toast.makeText(ctx,"已保存到相册 · 牛马工厂",Toast.LENGTH_SHORT).show()
                }catch(e:CancellationException){throw e}catch(_:Exception){error()}finally{saving=false}
            }
        }
    }) {
        if(saving)CircularProgressIndicator(Modifier.size(20.dp),color=tint,strokeWidth=2.dp)
        else Icon(if(saved) Icons.Outlined.Check else Icons.Outlined.FileDownload,if(saved)"原图已保存" else "保存原图",tint=if(source==null)tint.copy(alpha=.45f) else tint)
    }
}
