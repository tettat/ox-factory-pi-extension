package cn.oxfactory.mobile.preview

import android.util.Base64
import java.io.DataOutputStream
import java.io.File
import java.util.zip.CRC32

/** Valid 1px PNG with a large ancillary chunk; tests transfer bytes, not decode RAM. */
fun writeFixturePng(file:File,size:Long) {
    val pixel=Base64.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j4wAAAABJRU5ErkJggg==",Base64.DEFAULT)
    val type="tEXt".toByteArray();val keyword="fixture\u0000".toByteArray();val length=(size-pixel.size-12).toInt()
    require(length>=keyword.size);file.parentFile!!.mkdirs()
    DataOutputStream(file.outputStream().buffered()).use {out->
        out.write(pixel,0,pixel.size-12);out.writeInt(length);out.write(type)
        val crc=CRC32();crc.update(type);out.write(keyword);crc.update(keyword)
        val block=ByteArray(65536){65};var left=length-keyword.size
        while(left>0){val n=minOf(left,block.size);out.write(block,0,n);crc.update(block,0,n);left-=n}
        out.writeInt(crc.value.toInt());out.write(pixel,pixel.size-12,12)
    }
}
