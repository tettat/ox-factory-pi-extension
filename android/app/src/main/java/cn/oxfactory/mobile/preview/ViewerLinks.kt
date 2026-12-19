package cn.oxfactory.mobile.preview

import java.net.URI

data class ViewerSource(val account:String, val device:String, val worker:String="", val project:String="",val document:String="")
internal enum class ViewerKind { WEB, IMAGE, ATTACHMENT, LOCAL, UNSUPPORTED }
internal data class ViewerTarget(val kind:ViewerKind,val value:String)
private val imageSuffix = Regex("""\.(?:png|jpe?g|webp|gif|bmp|avif|heic|heif)$""", RegexOption.IGNORE_CASE)
private const val attachmentId="""(timg_[A-Za-z0-9_-]{3,160})"""
private val contentRoute=Regex("""^/api/talk-attachments/$attachmentId/content$""")
/** Desktop spellings are compared only against an already shared manifest; never read the filesystem. */
internal fun registeredDocument(raw:String,base:String,allowed:List<String>):String? {
    if(raw in allowed)return raw
    fun path(s:String):String {
        val n=s.replace('\\','/')
        return runCatching{java.nio.file.Paths.get(n).normalize().toString().replace('\\','/')}.getOrDefault(n)
    }
    val ref=path(raw)
    val relative=!ref.startsWith('/') && !Regex("^[A-Za-z]:").containsMatchIn(ref)
    val folder=base.replace('\\','/').substringBeforeLast('/',"")
    val names=listOfNotNull(if(relative && folder.isNotEmpty())path(folder+"/"+raw) else null,ref)
    return names.firstNotNullOfOrNull{n->allowed.singleOrNull {v->path(v)==n}}
}
private val localAttachment=Regex("""^(?:[A-Za-z]:/|/)[^\r\n?#]*?/\.pi/workers/attachments/web-talk/$attachmentId\.(?:png|jpe?g|webp|gif)$""",RegexOption.IGNORE_CASE)
internal fun viewerTarget(raw:String, image:Boolean=false):ViewerTarget {
    val src=raw.trim()
    if(src.isEmpty()||src.length>8192||src.any {it.isISOControl()}) return ViewerTarget(ViewerKind.UNSUPPORTED,"")
    if(safeWebLink(src)) {
        val path=runCatching { URI(src).path }.getOrNull().orEmpty()
        return ViewerTarget(if(image || imageSuffix.containsMatchIn(path)) ViewerKind.IMAGE else ViewerKind.WEB,src)
    }
    val normalized=src.replace('\\','/')
    val id=contentRoute.matchEntire(src)?.groupValues?.get(1) ?: localAttachment.matchEntire(normalized)?.groupValues?.get(1)
    if(id!=null) return ViewerTarget(ViewerKind.ATTACHMENT,id)
    // A desktop file is not a file on this phone. Only explicitly shared refs may resolve it.
    val local=Regex("""^[A-Za-z]:/""").containsMatchIn(normalized) || normalized.startsWith("sandbox:/mnt/data/") ||
        (!normalized.startsWith("//") && !Regex("""^[\w+-]+:""").containsMatchIn(normalized) && !normalized.startsWith("#"))
    return ViewerTarget(if(local) ViewerKind.LOCAL else ViewerKind.UNSUPPORTED,src)
}
