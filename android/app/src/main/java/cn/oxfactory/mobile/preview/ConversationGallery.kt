package cn.oxfactory.mobile.preview

import android.Manifest
import android.content.ContentResolver
import android.content.ContentUris
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.os.OperationCanceledException
import android.provider.MediaStore
import android.util.LruCache
import android.util.Size
import androidx.core.content.ContextCompat
import androidx.exifinterface.media.ExifInterface
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

internal const val PHOTO_PAGE_SIZE = 96
internal const val PHOTO_SELECTION_LIMIT = 6
internal data class GalleryPhoto(val id:Long, val modified:Long, val size:Long) {
    val uri:Uri get() = ContentUris.withAppendedId(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id)
}
internal data class PhotoAlbum(val id:Long, val name:String, val count:Int)
internal data class PhotoPage(val photos:List<GalleryPhoto>, val more:Boolean)
internal enum class PhotoAccess { FULL, LIMITED, NONE }
internal fun galleryPermissions() = when {
    Build.VERSION.SDK_INT >= 34 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
    Build.VERSION.SDK_INT >= 33 -> arrayOf(Manifest.permission.READ_MEDIA_IMAGES)
    else -> arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
}
internal fun photoAccess(context:Context):PhotoAccess {
    val grants=galleryPermissions().map {ContextCompat.checkSelfPermission(context,it)==PackageManager.PERMISSION_GRANTED}
    return if(grants.first()) PhotoAccess.FULL else if(grants.getOrNull(1)==true) PhotoAccess.LIMITED else PhotoAccess.NONE
}
internal fun togglePhoto(selected:List<Long>, id:Long, remaining:Int):List<Long> =
    if(id in selected) selected-id else if(selected.size<remaining.coerceIn(0,PHOTO_SELECTION_LIMIT)) selected+id else selected

// OpenCut's fast path: a metadata-only newest-first page, OS thumbnails for the
// visible cells, bounded sampled fallback. A picker owns its cache and grants.
internal class ConversationGallery(private val resolver:ContentResolver) {
    private val images=MediaStore.Images.Media.EXTERNAL_CONTENT_URI
    private val slots=Semaphore(4)
    private val memory=object:LruCache<String,Bitmap>(12*1024*1024){
        override fun sizeOf(key:String,value:Bitmap) = value.allocationByteCount
    }
    private val idCol=MediaStore.Images.Media._ID
    private val dateCol=MediaStore.Images.Media.DATE_MODIFIED
    private val bucket=MediaStore.Images.Media.BUCKET_ID
    private val bytes=MediaStore.Images.Media.SIZE
    private val types=MediaStore.Images.Media.MIME_TYPE
    private val readable="$bytes > 0 AND ($types IS NULL OR $types IN ('image/jpeg','image/jpg','image/png','image/webp','image/gif','image/heic','image/heif','image/avif','image/heic-sequence','image/heif-sequence','image/avif-sequence'))"

    private suspend fun <T> io(read:(CancellationSignal)->T):T=withContext(Dispatchers.IO) {
        suspendCancellableCoroutine { cont ->
            val signal=CancellationSignal()
            cont.invokeOnCancellation {signal.cancel()}
            try { signal.throwIfCanceled();val result=read(signal);if(cont.isActive)cont.resume(result) }
            catch(e:OperationCanceledException){cont.cancel(CancellationException("Gallery request cancelled",e))}
            catch(e:Exception){if(cont.isActive)cont.resumeWithException(e)}
        }
    }

    suspend fun page(album:Long?, after:GalleryPhoto?, limit:Int=PHOTO_PAGE_SIZE):PhotoPage=io { signal->
        require(limit in 1..PHOTO_PAGE_SIZE)
        val predicates=mutableListOf(readable);val args=mutableListOf<String>()
        if(album!=null){predicates+="$bucket = ?";args+=album.toString()}
        if(after!=null){
            if(after.modified<0){predicates+="($dateCol IS NULL AND $idCol < ?)";args+=after.id.toString()}
            else{predicates+="($dateCol < ? OR $dateCol IS NULL OR ($dateCol = ? AND $idCol < ?))"
                args+=listOf(after.modified.toString(),after.modified.toString(),after.id.toString())}
        }
        val where=predicates.joinToString(" AND ");val order="$dateCol DESC, $idCol DESC"
        val projection=arrayOf(idCol,dateCol,bytes)
        val query=Bundle().apply {
            putString(ContentResolver.QUERY_ARG_SQL_SELECTION,where)
            putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS,args.toTypedArray())
            putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER,order)
            putInt(ContentResolver.QUERY_ARG_LIMIT,limit+1)
        }
        val rows=ArrayList<GalleryPhoto>(limit+1)
        val cursor=try {resolver.query(images,projection,query,signal)}
            catch(_:IllegalArgumentException){resolver.query(images,projection,where,args.toTypedArray(),order,signal)}
        checkNotNull(cursor){"无法读取相册"}.use { c ->
            while(rows.size<=limit && c.moveToNext()){
                signal.throwIfCanceled();rows+=GalleryPhoto(c.getLong(0),if(c.isNull(1))-1 else c.getLong(1),c.getLong(2))
            }
        }
        PhotoPage(rows.take(limit),rows.size>limit)
    }
    // Album enumeration is optional and does not delay the first photo.
    suspend fun albums():List<PhotoAlbum> = io { signal ->
        val result=linkedMapOf<Long,PhotoAlbum>()
        checkNotNull(resolver.query(images,arrayOf(bucket,MediaStore.Images.Media.BUCKET_DISPLAY_NAME),readable,null,"$dateCol DESC, $idCol DESC",signal)).use {c->
            while(c.moveToNext()){
                signal.throwIfCanceled();if(c.isNull(0))continue
                val id=c.getLong(0);val old=result[id]
                result[id]=if(old==null) PhotoAlbum(id,c.getString(1)?.takeIf(String::isNotBlank)?:"其他图片",1) else old.copy(count=old.count+1)
            }
        }
        result.values.toList()
    }
    private fun key(p:GalleryPhoto,edge:Int)="${p.id}:${p.modified}:${p.size}:$edge"
    fun cached(p:GalleryPhoto,edge:Int):Bitmap?=memory.get(key(p,edge))
    suspend fun thumb(p:GalleryPhoto,edge:Int):Bitmap = slots.withPermit {
        require(edge in 64..512)
        cached(p,edge) ?: io {signal->
            val fast=if(Build.VERSION.SDK_INT>=29)try {resolver.loadThumbnail(p.uri,Size(edge,edge),signal)}
                catch(e:OperationCanceledException){throw e}catch(e:SecurityException){throw e}catch(_:Exception){null} else null
            val source=fast ?: sampledThumb(p.uri,edge,signal)
            val longest=maxOf(source.width,source.height)
            val b=if(longest<=edge)source else Bitmap.createScaledBitmap(source,
                (source.width.toLong()*edge/longest).coerceAtLeast(1).toInt(),
                (source.height.toLong()*edge/longest).coerceAtLeast(1).toInt(),true).also{if(it!==source)source.recycle()}
            signal.throwIfCanceled();memory.put(key(p,edge),b);b
        }
    }
    private fun sampledThumb(uri:Uri,edge:Int,signal:CancellationSignal):Bitmap {
        fun decode(o:BitmapFactory.Options)=resolver.openFileDescriptor(uri,"r",signal)?.use {BitmapFactory.decodeFileDescriptor(it.fileDescriptor,null,o)}
        val bounds=BitmapFactory.Options().apply {inJustDecodeBounds=true};decode(bounds)
        require(bounds.outWidth>0&&bounds.outHeight>0)
        val o=BitmapFactory.Options().apply {
            inSampleSize=photoSample(bounds.outWidth,bounds.outHeight,edge)
            inPreferredConfig=Bitmap.Config.ARGB_8888
        }
        signal.throwIfCanceled()
        val raw=checkNotNull(decode(o)){"无法读取缩略图"}
        val exif=try {resolver.openFileDescriptor(uri,"r",signal)?.use { ExifInterface(it.fileDescriptor).getAttributeInt(ExifInterface.TAG_ORIENTATION,1) } ?: 1}
            catch(e:OperationCanceledException){throw e}catch(e:SecurityException){throw e}catch(_:Exception){1}
        val matrix=photoOrientation(exif)
        return if(matrix.isIdentity)raw else Bitmap.createBitmap(raw,0,0,raw.width,raw.height,matrix,true).also {if(it!==raw)raw.recycle()}
    }
}
internal fun photoSample(width:Int,height:Int,edge:Int):Int {
    require(width>0&&height>0&&edge>0)
    var sample=1
    while((maxOf(width,height).toLong()+sample-1)/sample>edge&&sample<(1 shl 30))sample*=2
    return sample
}
internal fun photoOrientation(exif:Int)=Matrix().apply {when(exif){
    2->setScale(-1f,1f);3->setRotate(180f);4->setScale(1f,-1f)
    5->{setRotate(90f);postScale(-1f,1f)};6->setRotate(90f)
    7->{setRotate(270f);postScale(-1f,1f)};8->setRotate(270f)
    else->Unit
}}
