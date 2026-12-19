package cn.oxfactory.mobile.preview

import android.content.Context
import android.graphics.Bitmap
import android.util.LruCache
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withPermit
import okhttp3.*
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.Proxy
import java.net.UnknownHostException
import java.util.concurrent.TimeUnit
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** Separate unauthenticated clients. No factory session, Android cookies, redirect credentials or referrer. */
internal object ViewerImages {
    private val thumbs=object:LruCache<String,Bitmap>(8*1024*1024) {
        override fun sizeOf(key:String,value:Bitmap)=value.allocationByteCount
    }
    private val permits=Semaphore(3)
    fun cached(url:String):Bitmap?=thumbs.get(url)
    fun clear(){thumbs.evictAll()}
    private val client=OkHttpClient.Builder().cookieJar(CookieJar.NO_COOKIES)
        .followRedirects(false).followSslRedirects(false).callTimeout(30,TimeUnit.SECONDS).build()
    private fun publicAddress(addr:InetAddress):Boolean {
        val b=addr.address.map {it.toInt() and 255}
        if(addr.isAnyLocalAddress||addr.isLoopbackAddress||addr.isLinkLocalAddress||addr.isSiteLocalAddress||addr.isMulticastAddress) return false
        return if(b.size==16) b[0] in 0x20..0x3f else !(b[0] in listOf(0,10,127) || b[0]>=224 ||
            b[0]==100 && b[1] in 64..127 || b[0]==198 && b[1] in 18..19)
    }
    private val previews=client.newBuilder().proxy(Proxy.NO_PROXY).dns(object:Dns {
        override fun lookup(hostname:String):List<InetAddress> = Dns.SYSTEM.lookup(hostname).also {
            if(it.isEmpty()||it.any {addr->!publicAddress(addr)}) throw UnknownHostException("仅手动查看内网图片")
        }
    }).build()
    suspend fun bitmap(ctx:Context,raw:String,thumb:Boolean):Bitmap {
        if(!thumb) return withContext(Dispatchers.IO) {
            val full=download(ctx,raw,false)
            val k=minOf(1f,512f/maxOf(full.width,full.height))
            thumbs.put(raw,if(k==1f)full else Bitmap.createScaledBitmap(full,maxOf(1,(full.width*k).toInt()),maxOf(1,(full.height*k).toInt()),true))
            full
        }
        return permits.withPermit {thumbs.get(raw) ?: download(ctx,raw,true).also {thumbs.put(raw,it)}}
    }
    private suspend fun download(ctx:Context,raw:String,thumb:Boolean):Bitmap=withContext(Dispatchers.IO) {
        var url=raw
        val cap=if(thumb) 4L*1024*1024 else MAX_IMAGE_BYTES
        repeat(5) {
            require(safeWebLink(url))
            val req=Request.Builder().url(url).header("Accept","image/*").build()
            if(thumb) {
                // Literal addresses can bypass OkHttp DNS. Don't make unsolicited LAN requests.
                require(req.url.isHttps && !req.url.host.contains(':') && !Regex("""^[0-9.]+$""").matches(req.url.host))
            }
            val call=(if(thumb) previews else client).newCall(req)
            val response=suspendCancellableCoroutine<Response> {c->
                c.invokeOnCancellation {call.cancel()}
                call.enqueue(object:Callback {
                    override fun onFailure(call:Call,e:IOException){if(c.isActive)c.resumeWithException(e)}
                    @OptIn(ExperimentalCoroutinesApi::class)
                    override fun onResponse(call:Call,response:Response){c.resume(response){response.close()}}
                })
            }
            var next:String?=null
            response.use {r->
                if(r.code in listOf(301,302,303,307,308)) {
                    val dest=req.url.resolve(r.header("Location") ?: error("重定向无效")) ?: error("重定向无效")
                    require(!req.url.isHttps || dest.isHttps); next=dest.toString()
                } else {
                    require(r.isSuccessful)
                    val body=r.body ?: error("没有图片"); require(body.contentLength()<=cap)
                    require(body.contentType()?.type!="text")
                    val tmp=File.createTempFile("viewer-", ".part",ctx.cacheDir)
                    try {
                        tmp.outputStream().buffered().use {out->body.byteStream().use {input->
                            val buffer=ByteArray(32768);var n=0L
                            while(true){currentCoroutineContext().ensureActive(); val read=input.read(buffer); if(read<0)break
                                n+=read;require(n<=cap);out.write(buffer,0,read)}
                        }}
                        return@withContext DecodedImages.decode(tmp,if(thumb) 512 else 2048,cacheable=false)
                    } finally {tmp.delete()}
                }
            }
            url=next ?: error("无效的图片")
        }
        error("图片重定向过多")
    }
}
