package cn.oxfactory.mobile.preview

import android.content.ContentResolver
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.provider.OpenableColumns
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import kotlin.math.roundToInt
import kotlinx.coroutines.CancellationException

internal data class StagedPhoto(val name:String,val mime:String,val size:Long)
internal data class PhotoHeader(val mime:String,val convert:Boolean=false)
private fun ByteArray.ascii(start:Int,len:Int) = String(this,start,len,Charsets.US_ASCII)

// A cloud/document provider may return no MIME (or application/octet-stream).
// Use the same signatures as the factory, never the filename to select a format.
internal fun inspectPhotoHeader(b:ByteArray):PhotoHeader? {
    val n=b.size
    if(n>=8 && b.copyOfRange(0,8).contentEquals(byteArrayOf(-119,80,78,71,13,10,26,10)))return PhotoHeader("image/png")
    if(n>=3 && b[0]==(-1).toByte() && b[1]==(-40).toByte() && b[2]==(-1).toByte())return PhotoHeader("image/jpeg")
    if(n>=6 && b.ascii(0,6) in setOf("GIF87a","GIF89a"))return PhotoHeader("image/gif")
    if(n>=12 && b.ascii(0,4)=="RIFF" && b.ascii(8,4)=="WEBP")return PhotoHeader("image/webp")
    if(n>=16 && b.ascii(4,4)=="ftyp"){
        val box=(0..3).fold(0L){v,i->(v shl 8)+(b[i].toInt() and 255)}
        val end=if(box==0L)n else minOf(n.toLong(),box).toInt()
        val brands=(8..end-4 step 4).filter{it!=12}.map{b.ascii(it,4)}
        if(brands.any{it=="avif"||it=="avis"})return PhotoHeader("image/avif",true)
        if(brands.any{it in setOf("heic","heix","hevc","hevx","mif1","msf1")})return PhotoHeader("image/heif",true)
    }
    return null
}
internal fun stagedPhotoName(name:String?,mime:String,converted:Boolean=false):String {
    val ext=when(mime){"image/jpeg"->"jpg";"image/png"->"png";"image/gif"->"gif";else->"webp"}
    val safe=name.orEmpty().substringAfterLast('/').substringAfterLast('\\').trim().replace(Regex("[\\p{Cntrl}]"),"").take(145)
    if(safe.isEmpty())return "照片.$ext"
    return if(converted)safe.substringBeforeLast('.',safe).ifEmpty{"照片"}+".$ext" else safe
}
internal fun copyPhotoStream(input:InputStream,file:File,limit:Long=MAX_IMAGE_BYTES,check:()->Unit={}):Long {
    val buffer=ByteArray(64*1024);var total=0L
    file.outputStream().buffered().use {out->
        while(true){check();val n=input.read(buffer);if(n<0)break
            total+=n;require(total<=limit){"单张图片不能超过 50 MiB"};out.write(buffer,0,n)
        }
    }
    require(total>0){"图片为空"};return total
}

internal object ChatPhotoImport {
    /** Stream the selected URI just once. Supported originals are byte-identical,
     * including animation, transparency and metadata. Only HEIF/AVIF need a
     * bounded JPEG send copy because the factory cannot ingest those formats. */
    fun stage(resolver:ContentResolver,uri:Uri,file:File,check:()->Unit={}):StagedPhoto {
        require(uri.scheme==ContentResolver.SCHEME_CONTENT){"请选择相册或系统文件中的图片"}
        var name:String?=null;var size=-1L
        try {
            try {resolver.query(uri,arrayOf(OpenableColumns.DISPLAY_NAME,OpenableColumns.SIZE),null,null,null)?.use {c->
                if(c.moveToFirst()){
                    val ni=c.getColumnIndex(OpenableColumns.DISPLAY_NAME);if(ni>=0&&!c.isNull(ni))name=c.getString(ni)
                    val si=c.getColumnIndex(OpenableColumns.SIZE);if(si>=0&&!c.isNull(si))size=c.getLong(si)
                }
            }}catch(e:SecurityException){throw e}catch(_:RuntimeException){/* optional provider metadata */}
            require(size<=MAX_IMAGE_BYTES){"单张图片不能超过 50 MiB"}
            val stream=try {resolver.openInputStream(uri)}catch(_:FileNotFoundException){null}
            val written=if(stream!=null)stream.use {copyPhotoStream(it,file,check=check)} else {
                resolver.openTypedAssetFileDescriptor(uri,"image/*",null)?.use {fd->fd.createInputStream().use {copyPhotoStream(it,file,check=check)}}
                    ?: throw FileNotFoundException()
            }
            val prefix=ByteArray(128);val n=file.inputStream().use {it.read(prefix)}
            val header=inspectPhotoHeader(prefix.copyOf(n.coerceAtLeast(0))) ?: throw IllegalArgumentException("不支持这种图片格式")
            if(!header.convert)return StagedPhoto(stagedPhotoName(name,header.mime),header.mime,written)
            check()
            val bitmap=decodeForJpeg(file)
            val next=File(file.parentFile,file.name+".jpg.part")
            try{
                next.outputStream().buffered().use{require(bitmap.compress(Bitmap.CompressFormat.JPEG,92,it)){"无法转换照片"}}
                check();require(next.length() in 1..MAX_IMAGE_BYTES){"照片超出可发送大小"}
                // Same app-private directory. On Android rename replaces atomically.
                require(next.renameTo(file)){"无法保存转换后的照片"}
            }finally{bitmap.recycle();next.delete()}
            return StagedPhoto(stagedPhotoName(name,"image/jpeg",true),"image/jpeg",file.length())
        }catch(e:CancellationException){throw e}
        catch(e:SecurityException){throw IllegalArgumentException("无权读取这张照片，请从系统文件重新选择",e)}
        catch(e:FileNotFoundException){throw IllegalArgumentException("找不到原图，请确认照片在手机上或从系统文件选择",e)}
        catch(e:IOException){throw IllegalArgumentException("无法读取原图，请检查照片是否已下载及手机可用空间",e)}
    }
    private fun decodeForJpeg(file:File):Bitmap {
        val edge=3840
        if(Build.VERSION.SDK_INT>=28) return try {
            ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)){decoder,info,_->
                val w=info.size.width;val h=info.size.height
                require(w>0&&h>0){"图片尺寸无效"}
                val ratio=minOf(1.0,edge.toDouble()/maxOf(w,h),kotlin.math.sqrt(8000000.0/(w.toDouble()*h)))
                decoder.allocator=ImageDecoder.ALLOCATOR_SOFTWARE
                decoder.setTargetSize((w*ratio).roundToInt().coerceAtLeast(1),(h*ratio).roundToInt().coerceAtLeast(1))
            }
        }catch(e:IOException){throw IllegalArgumentException("此手机无法解码这张 HEIF / AVIF 照片",e)}
        return DecodedImages.decode(file,2048,cacheable=false)
    }
}
