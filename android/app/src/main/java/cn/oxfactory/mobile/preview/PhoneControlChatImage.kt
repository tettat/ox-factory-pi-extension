package cn.oxfactory.mobile.preview

import android.graphics.BitmapFactory
import androidx.compose.foundation.Image
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.compose.ui.window.Dialog
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

@Composable internal fun PhoneControlChatImage(operation:String,computer:String,session:String,origin:String) {
    val control=(LocalContext.current.applicationContext as OxApplication).phoneControl
    var bitmap by remember(operation,computer,session,origin){mutableStateOf<androidx.compose.ui.graphics.ImageBitmap?>(null)}
    var full by remember {mutableStateOf(false)}
    LaunchedEffect(operation,computer,session,origin){bitmap=withContext(Dispatchers.IO){runCatching {control.frames.read("$origin|$session",computer,operation)?.let {BitmapFactory.decodeByteArray(it,0,it.size)}?.asImageBitmap()}.getOrNull()}}
    if(bitmap!=null)Image(bitmap!!,"手机工作屏截图",Modifier.padding(vertical=8.dp).fillMaxWidth().heightIn(max=360.dp).clickable{full=true})
    else Text("此设备未保存这张截图",color=fc.secondary,style=MaterialTheme.typography.bodySmall)
    if(full&&bitmap!=null)Dialog(onDismissRequest={full=false}){Surface(shape=MaterialTheme.shapes.large){Image(bitmap!!,"手机工作屏截图",Modifier.fillMaxWidth().clickable{full=false})}}
}
