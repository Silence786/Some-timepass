package com.example

import android.annotation.SuppressLint
import android.content.ContentValues
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Environment
import android.provider.MediaStore
import android.util.Base64
import android.view.HapticFeedbackConstants
import android.view.ViewGroup
import android.webkit.ConsoleMessage
import android.webkit.JavascriptInterface
import android.webkit.MimeTypeMap
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.ComponentActivity
import androidx.activity.SystemBarStyle
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.FileProvider
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONObject

class MainActivity : ComponentActivity() {

  private var pendingFileCallback: ValueCallback<Array<Uri>>? = null
  private val exportFiles = ConcurrentHashMap<String, ExportSession>()
  private var activeWebView: WebView? = null

  private data class ExportSession(
    val file: File,
    val filename: String,
    val mimeType: String,
    val stream: FileOutputStream,
  )

  override fun onCreate(savedInstanceState: Bundle?) {
    super.onCreate(savedInstanceState)
    enableEdgeToEdge(
      statusBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT),
      navigationBarStyle = SystemBarStyle.dark(AndroidColor.TRANSPARENT),
    )

    setContent {
      val rootView = LocalView.current
      var canHandleBackInWeb by remember { mutableStateOf(true) }

      val multiFilePicker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenMultipleDocuments()) { uris ->
          val cb = pendingFileCallback
          pendingFileCallback = null
          if (cb != null) {
            cb.onReceiveValue(if (uris.isEmpty()) null else uris.toTypedArray())
          }
        }

      val singleFilePicker =
        rememberLauncherForActivityResult(ActivityResultContracts.OpenDocument()) { uri ->
          val cb = pendingFileCallback
          pendingFileCallback = null
          if (cb != null) {
            cb.onReceiveValue(if (uri == null) null else arrayOf(uri))
          }
        }

      BackHandler(enabled = canHandleBackInWeb) {
        val wv = activeWebView
        if (wv != null) {
          wv.evaluateJavascript(
            "(function(){ return window.__smsHandleBack ? window.__smsHandleBack() : false; })()"
          ) { result ->
            if (result != "true") {
              if (wv.canGoBack()) {
                wv.goBack()
              } else {
                canHandleBackInWeb = false
                onBackPressedDispatcher.onBackPressed()
              }
            }
          }
        } else {
          canHandleBackInWeb = false
          onBackPressedDispatcher.onBackPressed()
        }
      }

      DisposableEffect(Unit) {
        onDispose {
          pendingFilePickerAbort()
          exportFiles.values.forEach {
            runCatching { it.stream.close() }
          }
          exportFiles.clear()
        }
      }

      Box(
        modifier = Modifier
          .fillMaxSize()
          .background(Color(0xFF080A0F))
          .windowInsetsPadding(WindowInsets.safeDrawing)
          .semantics { contentDescription = "Silent Motion Studio Workspace" }
      ) {
        AndroidView(
          modifier = Modifier.fillMaxSize(),
          factory = { ctx ->
            createConfiguredWebView(
              context = ctx,
              onLaunchFileChooser = { acceptTypes, allowMultiple, callback ->
                pendingFileCallback?.onReceiveValue(null)
                pendingFileCallback = callback
                val mimes = normalizeMimeTypes(acceptTypes)
                if (allowMultiple) {
                  multiFilePicker.launch(mimes)
                } else {
                  singleFilePicker.launch(mimes)
                }
              },
              onHaptic = { kind ->
                val flag =
                  when (kind) {
                    "heavy" -> HapticFeedbackConstants.LONG_PRESS
                    "select" -> HapticFeedbackConstants.CONTEXT_CLICK
                    else -> HapticFeedbackConstants.CLOCK_TICK
                  }
                rootView.performHapticFeedback(flag)
              },
            ).also { activeWebView = it }
          },
        )
      }
    }
  }

  private fun pendingFilePickerAbort() {
    pendingFileCallback?.onReceiveValue(null)
    pendingFileCallback = null
  }

  @SuppressLint("SetJavaScriptEnabled")
  private fun createConfiguredWebView(
    context: android.content.Context,
    onLaunchFileChooser:
      (
        acceptTypes: Array<String>?,
        allowMultiple: Boolean,
        callback: ValueCallback<Array<Uri>>,
      ) -> Unit,
    onHaptic: (String) -> Unit,
  ): WebView {
    val webView = WebView(context)
    webView.layoutParams =
      ViewGroup.LayoutParams(
        ViewGroup.LayoutParams.MATCH_PARENT,
        ViewGroup.LayoutParams.MATCH_PARENT,
      )
    webView.setBackgroundColor(AndroidColor.parseColor("#080A0F"))

    webView.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      databaseEnabled = true
      allowFileAccess = true
      allowContentAccess = true
      mediaPlaybackRequiresUserGesture = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      useWideViewPort = true
      loadWithOverviewMode = true
      builtInZoomControls = false
      displayZoomControls = false
      cacheMode = WebSettings.LOAD_DEFAULT
    }

    webView.webViewClient =
      object : WebViewClient() {
        override fun shouldInterceptRequest(
          view: WebView,
          request: WebResourceRequest,
        ): WebResourceResponse? {
          val url = request.url
          if (url.host != "appassets.local") return null
          var relPath = url.path?.trimStart('/') ?: ""
          if (relPath.isEmpty()) relPath = "index.html"
          if (relPath.contains("..")) return null
          val assetPath = "www/$relPath"
          return try {
            val stream = context.assets.open(assetPath)
            val mime = guessMimeType(relPath)
            val headers =
              mapOf(
                "Access-Control-Allow-Origin" to "*",
                "Cache-Control" to "no-cache",
              )
            WebResourceResponse(mime, "UTF-8", 200, "OK", headers, stream)
          } catch (_: IOException) {
            WebResourceResponse(
              "text/plain",
              "UTF-8",
              404,
              "Not Found",
              emptyMap(),
              ByteArrayInputStream("Asset not found: $assetPath".toByteArray()),
            )
          }
        }
      }

    webView.webChromeClient =
      object : WebChromeClient() {
        override fun onShowFileChooser(
          webView: WebView?,
          filePathCallback: ValueCallback<Array<Uri>>,
          fileChooserParams: FileChooserParams,
        ): Boolean {
          val multiple = fileChooserParams.mode == FileChooserParams.MODE_OPEN_MULTIPLE
          onLaunchFileChooser(fileChooserParams.acceptTypes, multiple, filePathCallback)
          return true
        }

        override fun onConsoleMessage(consoleMessage: ConsoleMessage?): Boolean {
          return super.onConsoleMessage(consoleMessage)
        }
      }

    webView.addJavascriptInterface(
      StudioBridge(
        onHaptic = onHaptic,
        onExportComplete = { payload ->
          webView.post {
            val escaped = JSONObject.quote(payload)
            webView.evaluateJavascript(
              "window.__onAndroidExportDone && window.__onAndroidExportDone($escaped);",
              null,
            )
          }
        },
      ),
      "AndroidBridge",
    )

    webView.loadUrl("https://appassets.local/index.html")
    return webView
  }

  private fun normalizeMimeTypes(rawTypes: Array<String>?): Array<String> {
    if (rawTypes.isNullOrEmpty()) return arrayOf("*/*")
    val expanded = mutableListOf<String>()
    for (entry in rawTypes) {
      for (part in entry.split(",")) {
        val trimmed = part.trim()
        if (trimmed.isEmpty()) continue
        if (trimmed.startsWith(".")) {
          val ext = trimmed.removePrefix(".").lowercase()
          val mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(ext)
          if (mime != null) expanded.add(mime) else expanded.add("*/*")
        } else {
          expanded.add(trimmed)
        }
      }
    }
    if (expanded.isEmpty()) return arrayOf("*/*")
    return expanded.distinct().toTypedArray()
  }

  private fun guessMimeType(path: String): String {
    val lower = path.lowercase()
    return when {
      lower.endsWith(".html") -> "text/html"
      lower.endsWith(".js") || lower.endsWith(".mjs") -> "application/javascript"
      lower.endsWith(".css") -> "text/css"
      lower.endsWith(".json") -> "application/json"
      lower.endsWith(".svg") -> "image/svg+xml"
      lower.endsWith(".png") -> "image/png"
      lower.endsWith(".jpg") || lower.endsWith(".jpeg") -> "image/jpeg"
      lower.endsWith(".webp") -> "image/webp"
      lower.endsWith(".wasm") -> "application/wasm"
      lower.endsWith(".cube") || lower.endsWith(".txt") -> "text/plain"
      else -> "application/octet-stream"
    }
  }

  inner class StudioBridge(
    private val onHaptic: (String) -> Unit,
    private val onExportComplete: (String) -> Unit,
  ) {
    @JavascriptInterface
    fun haptic(kind: String) {
      runOnUiThread { onHaptic(kind) }
    }

    @JavascriptInterface
    fun getCapabilities(): String {
      val json = JSONObject()
      json.put("platform", "android")
      json.put("sdkInt", Build.VERSION.SDK_INT)
      json.put("model", Build.MODEL ?: "Android")
      return json.toString()
    }

    @JavascriptInterface
    fun startExport(exportId: String, filename: String, mimeType: String): Boolean {
      return try {
        val dir = File(cacheDir, "exports").apply { mkdirs() }
        val safeName = filename.replace(Regex("[^a-zA-Z0-9._-]"), "_")
        val file = File(dir, safeName)
        if (file.exists()) file.delete()
        val stream = FileOutputStream(file, false)
        exportFiles[exportId] = ExportSession(file, safeName, mimeType, stream)
        true
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun appendExportChunk(exportId: String, base64Chunk: String): Boolean {
      val session = exportFiles[exportId] ?: return false
      return try {
        val bytes = Base64.decode(base64Chunk, Base64.DEFAULT)
        session.stream.write(bytes)
        true
      } catch (_: Exception) {
        false
      }
    }

    @JavascriptInterface
    fun finishExport(exportId: String, shareAfterSave: Boolean) {
      val session = exportFiles.remove(exportId)
      if (session == null) {
        onExportComplete(
          JSONObject()
            .put("ok", false)
            .put("exportId", exportId)
            .put("error", "Export session not found")
            .toString()
        )
        return
      }

      try {
        session.stream.flush()
        session.stream.close()

        var savedLocation = session.file.absolutePath
        var savedUri: Uri? = null

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
          val resolver = contentResolver
          val collection =
            when {
              session.mimeType.startsWith("video/") ->
                MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
              session.mimeType.startsWith("image/") ->
                MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
              else -> MediaStore.Downloads.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY)
            }
          val relativeDir =
            when {
              session.mimeType.startsWith("video/") ->
                "${Environment.DIRECTORY_MOVIES}/SilentMotionStudio"
              session.mimeType.startsWith("image/") ->
                "${Environment.DIRECTORY_PICTURES}/SilentMotionStudio"
              else -> "${Environment.DIRECTORY_DOWNLOADS}/SilentMotionStudio"
            }
          val values =
            ContentValues().apply {
              put(MediaStore.MediaColumns.DISPLAY_NAME, session.filename)
              put(MediaStore.MediaColumns.MIME_TYPE, session.mimeType)
              put(MediaStore.MediaColumns.RELATIVE_PATH, relativeDir)
              put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
          val uri = resolver.insert(collection, values)
          if (uri != null) {
            resolver.openOutputStream(uri)?.use { out ->
              session.file.inputStream().use { input -> input.copyTo(out) }
            }
            values.clear()
            values.put(MediaStore.MediaColumns.IS_PENDING, 0)
            resolver.update(uri, values, null, null)
            savedUri = uri
            savedLocation = "$relativeDir/${session.filename}"
          }
        } else {
          val exportDir = File(filesDir, "exports").apply { mkdirs() }
          val permanentFile = File(exportDir, session.filename)
          session.file.copyTo(permanentFile, overwrite = true)
          savedLocation = permanentFile.absolutePath
          savedUri =
            FileProvider.getUriForFile(
              this@MainActivity,
              "${packageName}.fileprovider",
              permanentFile,
            )
        }

        if (shareAfterSave) {
          val shareUri =
            savedUri
              ?: FileProvider.getUriForFile(
                this@MainActivity,
                "${packageName}.fileprovider",
                session.file,
              )
          runOnUiThread {
            val shareIntent =
              Intent(Intent.ACTION_SEND).apply {
                type = session.mimeType
                putExtra(Intent.EXTRA_STREAM, shareUri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
              }
            startActivity(Intent.createChooser(shareIntent, "Share ${session.filename}"))
          }
        }

        onExportComplete(
          JSONObject()
            .put("ok", true)
            .put("exportId", exportId)
            .put("location", savedLocation)
            .put("filename", session.filename)
            .toString()
        )
      } catch (e: Exception) {
        onExportComplete(
          JSONObject()
            .put("ok", false)
            .put("exportId", exportId)
            .put("error", e.message ?: "Failed to save export")
            .toString()
        )
      }
    }
  }
}
