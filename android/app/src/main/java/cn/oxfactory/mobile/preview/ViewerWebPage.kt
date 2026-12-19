package cn.oxfactory.mobile.preview

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.http.SslError
import android.webkit.*
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.viewinterop.AndroidView
import java.io.ByteArrayInputStream

/** Only navigates web origins. No JS bridge, factory headers, local file access,
 * Android app intents, file pickers, or page-initiated downloads. */
@SuppressLint("SetJavaScriptEnabled")
@Composable internal fun ViewerWebPage(initial:String,onView:(WebView?)->Unit,onLocation:(String,Boolean)->Unit,
    onTitle:(String)->Unit,onBusy:(Boolean)->Unit,onError:(String)->Unit) {
    val view by rememberUpdatedState(onView);val location by rememberUpdatedState(onLocation)
    val title by rememberUpdatedState(onTitle);val busy by rememberUpdatedState(onBusy);val failed by rememberUpdatedState(onError)
    var hasRenderer by remember {mutableStateOf(true)}
    if(!hasRenderer)return
    AndroidView(modifier=Modifier.fillMaxSize(),factory={ctx->
        WebView(ctx).apply {
            settings.apply {
                javaScriptEnabled=true;domStorageEnabled=true;allowFileAccess=false;allowContentAccess=false
                @Suppress("DEPRECATION") setAllowFileAccessFromFileURLs(false)
                @Suppress("DEPRECATION") setAllowUniversalAccessFromFileURLs(false)
                javaScriptCanOpenWindowsAutomatically=false;setSupportMultipleWindows(false);safeBrowsingEnabled=true
                mixedContentMode=WebSettings.MIXED_CONTENT_NEVER_ALLOW;mediaPlaybackRequiresUserGesture=true
                setSupportZoom(true);builtInZoomControls=true;displayZoomControls=false
                useWideViewPort=true;loadWithOverviewMode=true
            }
            CookieManager.getInstance().setAcceptThirdPartyCookies(this,false)
            webChromeClient=object:WebChromeClient(){
                override fun onReceivedTitle(v:WebView?,t:String?){title(t.orEmpty().take(160))}
                override fun onPermissionRequest(request:PermissionRequest){request.deny()}
            }
            setDownloadListener {_,_,_,_,_->failed("此链接需要下载。请用浏览器打开。")}
            webViewClient=object:WebViewClient(){
                override fun shouldOverrideUrlLoading(v:WebView,r:WebResourceRequest):Boolean {
                    val blocked=!safeWebLink(r.url.toString())
                    if(blocked && r.isForMainFrame)failed("网页试图打开外部应用，已留在查看器内。")
                    return blocked
                }
                override fun shouldInterceptRequest(v:WebView,r:WebResourceRequest):WebResourceResponse? {
                    return if(r.url.scheme in listOf("http","https"))null else WebResourceResponse("text/plain","utf-8",ByteArrayInputStream(ByteArray(0)))
                }
                override fun onPageStarted(v:WebView,u:String?,favicon:Bitmap?){busy(true);if(u!=null&&safeWebLink(u))location(u,v.canGoBack())}
                override fun onPageFinished(v:WebView,u:String?){if(u!=null&&safeWebLink(u))location(u,v.canGoBack());busy(false)}
                override fun doUpdateVisitedHistory(v:WebView,u:String?,isReload:Boolean){if(u!=null&&safeWebLink(u))location(u,v.canGoBack())}
                override fun onReceivedError(v:WebView,r:WebResourceRequest,e:WebResourceError){if(r.isForMainFrame)failed("网页未能载入。请检查连接或用浏览器打开。")}
                override fun onReceivedHttpError(v:WebView,r:WebResourceRequest,h:WebResourceResponse){if(r.isForMainFrame)failed("网页返回 "+h.statusCode+"，暂时无法打开。")}
                override fun onReceivedSslError(v:WebView,h:SslErrorHandler,e:SslError){h.cancel();if(e.url==v.url)failed("网站证书无效，已停止加载。")}
                override fun onRenderProcessGone(v:WebView,d:RenderProcessGoneDetail):Boolean {
                    hasRenderer=false;view(null);failed("网页已关闭，可重新载入。");return true
                }
            }
            view(this);loadUrl(initial)
        }
    },onRelease={v->view(null);v.destroy()},update={})
}
