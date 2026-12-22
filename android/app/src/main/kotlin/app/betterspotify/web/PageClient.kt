package app.betterspotify.web

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.net.Uri
import android.webkit.RenderProcessGoneDetail
import android.webkit.ServiceWorkerClient
import android.webkit.ServiceWorkerController
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import app.betterspotify.net.originOf
import app.betterspotify.offline.OfflineFiles

/** Keeps the window on the server's pages and hands out downloaded covers. */
@SuppressLint("MissingOnRenderProcessGone") // Lint does not see the one below.
class PageClient(
    private val origin: String,
    private val files: OfflineFiles,
    private val window: Window,
) : WebViewClient() {
    interface Window {
        fun pageStarted()
        fun pageFailed()
        fun pageCrashed()
        fun openOutside(address: Uri)
    }

    /** With a service worker most requests come from there and not from the page. */
    fun watchServiceWorker() {
        ServiceWorkerController.getInstance().setServiceWorkerClient(object : ServiceWorkerClient() {
            override fun shouldInterceptRequest(request: WebResourceRequest): WebResourceResponse? = cover(request)
        })
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? = cover(request)

    /** The app is closed while it downloads, so the page's own cache may not have the covers. */
    private fun cover(request: WebResourceRequest): WebResourceResponse? {
        val path = request.url.path ?: return null
        if (request.method != "GET" || !path.startsWith(COVERS) || originOf(request.url.toString()) != origin) return null
        val size = request.url.getQueryParameter("size")?.toIntOrNull() ?: return null
        val file = files.cover(path.removePrefix(COVERS), size) ?: return null
        return WebResourceResponse("image/jpeg", null, file.inputStream())
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        if (originOf(request.url.toString()) == origin) return false
        if (request.url.scheme in OUTSIDE) window.openOutside(request.url)
        return true
    }

    override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) = window.pageStarted()

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) window.pageFailed()
    }

    /** A proxy answers while the server restarts. */
    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, response: WebResourceResponse) {
        if (request.isForMainFrame && response.statusCode >= 500) window.pageFailed()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        window.pageCrashed()
        return true
    }

    private companion object {
        const val COVERS = "/api/covers/"
        val OUTSIDE = setOf("http", "https", "mailto")
    }
}
