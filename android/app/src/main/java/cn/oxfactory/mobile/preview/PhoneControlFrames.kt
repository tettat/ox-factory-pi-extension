package cn.oxfactory.mobile.preview

import java.io.File
import java.util.Base64

/** Local-only screenshot cache. No URL, filesystem path or authority from chat text. */
internal class PhoneControlFrames(private val root:File) {
    private val id=Regex("[A-Za-z0-9_-]{8,100}")
    @Synchronized fun save(scope:String,computer:String,operation:String,base64:String):Boolean=runCatching {
        require(scope.isNotBlank()&&computer.isNotBlank()&&id.matches(operation)&&base64.length<=190000)
        val bytes=Base64.getDecoder().decode(base64)
        require(bytes.size in 4..140000&&bytes[0]==0xff.toByte()&&bytes[1]==0xd8.toByte()&&bytes[2]==0xff.toByte())
        val dir=File(root,digest("$scope|$computer"));check(dir.mkdirs()||dir.isDirectory)
        val file=File(dir,"$operation.jpg");file.writeBytes(bytes)
        val all=root.listFiles().orEmpty().filter {it.isDirectory&&it.name.matches(Regex("[a-f0-9]{64}"))}.flatMap {it.listFiles().orEmpty().filter {f->f.extension=="jpg"}}.sortedByDescending {it.lastModified()}
        var total=0L;all.forEachIndexed {index,f->total+=f.length();if(index>=128||total>18_000_000)f.delete()}
        file.exists()
    }.getOrDefault(false)
    @Synchronized fun read(scope:String,computer:String,operation:String):ByteArray? {
        if(!id.matches(operation))return null
        val f=File(File(root,digest("$scope|$computer")),"$operation.jpg")
        return if(f.isFile&&f.length() in 4..140000)f.readBytes()else null
    }
    @Synchronized fun clear(scope:String,computers:Collection<String>) {
        computers.forEach {pc->File(root,digest("$scope|$pc")).listFiles().orEmpty().filter {it.extension=="jpg"}.forEach {it.delete()}}
    }
}
internal val controlImageMarker=Regex("!\\[工作屏\\]\\(ox-phone-screen:([A-Za-z0-9_-]{8,100})\\)")
