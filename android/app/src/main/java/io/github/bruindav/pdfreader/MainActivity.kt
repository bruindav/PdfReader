// fix-3
// fix-4: opslaan robuust gemaakt (bug: 0 KB-bestand op SD-kaart):
//        - het WebView-renderproces dat op de achtergrond (tijdens de mapkiezer) wordt gestopt, herstartte
//          de hele Activity; daardoor ging de wachtende opslag verloren en bleef het nieuwe document leeg.
//          Nu wordt alleen de WebView opnieuw opgebouwd;
//        - de wachtende opslag wordt bewaard (bestand in cacheDir + onSaveInstanceState) en na herstel alsnog
//          geschreven; resultaten wachten tot de web-app weer 'ready' meldt;
//        - controle vóór de mapkiezer (aantal bytes, > 0, begint met %PDF-), schrijven met "wt"/"w",
//          flush + sync, grootte controleren; mislukt het, dan wordt het lege document verwijderd.
// fix-5: tekstvergroting van Android (lettergrootte in Instellingen -> WebView-textZoom) begrensd op 115%.
//        Bij grote lettergroottes liepen de labels van de onderbalk over elkaar. De PDF zelf wordt niet
//        door textZoom vergroot; daarvoor is zoomen (knijpen, Groter) bedoeld. Info-pagina's (help.html,
//        privacy.html, disclaimer.html) openen binnen de app; de terugknop werkt via de WebView-geschiedenis.
// fix-7: native HTTPS-route voor de AI-samenvatting ('http-request'/'http-abort'): alleen POST, alleen naar
//        exact https://api.mistral.ai/v1/chat/completions en https://api.anthropic.com/v1/messages, vaste lijst
//        headers, geen redirects, time-outs, begrensde grootte; sleutel/tekst/antwoord worden nooit gelogd.
//        Reden: api.mistral.ai staat browserverzoeken (CORS) niet aantoonbaar toe. Plus 'share-text' (samenvatting
//        delen via het Android-deelmenu). 'hello' meldt http:true zodat de web-app weet dat dit kan.
// fix-13: het HUIDIGE document hernoemen en verwijderen ('file-rename'/'file-delete'). De app onthoudt de bron-URI
//         van het laatst doorgegeven document en geeft in 'file-begin' mee of dat kan (canRename/canDelete/reason).
//         Alleen voor die ene URI (de web-app noemt alleen het fileId, nooit een URI), alleen via
//         DocumentsContract (document-URI met FLAG_SUPPORTS_RENAME/DELETE en schrijfrecht). Bij de eigen
//         bestandskiezer wordt persistable lees+schrijfrecht gevraagd (alleen voor het huidige document; oude rechten
//         worden losgelaten). Naam wordt hier opnieuw gecontroleerd. 'hello' meldt fileOps:true.
// PdfReader voor Android: een WebView-schil rond de web-app op https://bruindav.github.io/PdfReader/.
// - Verschijnt in "Openen met" en "Delen" voor PDF's en kan standaard-PDF-app worden.
// - Geeft de bytes van het gekozen bestand door aan de web-app via een berichtenbrug
//   (WebViewCompat.addWebMessageListener, alleen voor de origin https://bruindav.github.io).
// - Opslaan/delen vanuit de web-app gaat terug via dezelfde brug naar de Android-mapkiezer of het deelmenu.
package io.github.bruindav.pdfreader

import android.annotation.SuppressLint
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.ApplicationInfo
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.OpenableColumns
import android.provider.DocumentsContract
import android.os.ParcelFileDescriptor
import android.util.Base64
import android.util.Log
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.webkit.RenderProcessGoneDetail
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.activity.OnBackPressedCallback
import androidx.activity.SystemBarStyle
import androidx.activity.enableEdgeToEdge
import androidx.activity.result.contract.ActivityResultContracts
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.content.IntentCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.ServiceWorkerControllerCompat
import androidx.webkit.WebMessageCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.io.ByteArrayOutputStream
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Future
import javax.net.ssl.HttpsURLConnection
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class MainActivity : ComponentActivity() {

    companion object {
        const val START_URL = "https://bruindav.github.io/PdfReader/"
        const val HOST = "bruindav.github.io"
        const val ORIGIN = "https://$HOST"
        const val PATH_PREFIX = "/PdfReader/"
        const val BRIDGE_NAME = "PdfReaderAndroid"
        const val MAX_BYTES = 200L * 1024 * 1024
        const val CHUNK = 512 * 1024
        const val PDF_MIME = "application/pdf"
        const val TAG = "PdfReader"
        const val MAX_TEXT_ZOOM = 115 // fix-5: zie configureWebView()

        // fix-7: AI-verzoeken – uitsluitend deze adressen en headers.
        val AI_URLS = setOf(
            "https://api.mistral.ai/v1/chat/completions",
            "https://api.anthropic.com/v1/messages",
        )
        val AI_HEADERS = setOf("content-type", "accept", "authorization", "x-api-key", "anthropic-version")
        const val AI_MAX_REQUEST = 2 * 1024 * 1024 // tekens
        const val AI_MAX_RESPONSE = 1024 * 1024 // bytes
        const val AI_CONNECT_TIMEOUT = 15_000
        const val AI_MAX_TIMEOUT = 180_000

        // fix-13: hernoemen
        const val MAX_NAME = 200
        private val BAD_NAME_CHARS = Regex("[/\\\\:*?\"<>|\\u0000-\\u001f\\u007f]")

        /** fix-13: geldige nieuwe bestandsnaam of null. Geen pad, geen besturingstekens, ≤ 200 tekens, eindigt op .pdf. */
        fun validRenameName(raw: String): String? {
            val name = raw.trim()
            if (name.length > MAX_NAME || name.length < 5) return null
            if (!name.lowercase().endsWith(".pdf")) return null
            if (BAD_NAME_CHARS.containsMatchIn(name)) return null
            val base = name.dropLast(4).trim()
            if (base.isEmpty() || base.all { it == '.' }) return null
            return name
        }
    }

    /** fix-13: het document dat de web-app nu toont (laatst volledig doorgegeven via file-end). */
    private class CurrentDoc(val id: Int, val uri: Uri, val name: String)

    /** fix-13: wat met dat document mag. reason: ok | other-app | read-only | unknown */
    private class Caps(val canRename: Boolean, val canDelete: Boolean, val reason: String)

    /** Een PDF die de web-app naar ons stuurt om op te slaan of te delen. */
    private class Upload(
        val id: Int,
        val name: String,
        val action: String,
        val size: Long, // opgegeven grootte uit save-begin
        val file: File,
        val out: FileOutputStream,
    ) {
        var written = 0L // alleen op de hoofdthread
        @Volatile var failed = false
        @Volatile var tooBig = false
    }

    private lateinit var webView: WebView
    private lateinit var errorView: View
    private lateinit var statusSpacer: View
    private lateinit var root: LinearLayout
    private lateinit var webContainer: FrameLayout

    private val io: ExecutorService = Executors.newSingleThreadExecutor()
    private val net: ExecutorService = Executors.newFixedThreadPool(2) // fix-7: AI-verzoeken
    private val httpCalls = ConcurrentHashMap<Int, Future<*>>() // fix-7
    private val mainHandler = Handler(Looper.getMainLooper())
    private val fileIds = AtomicInteger(1)

    private var bridgeSupported = false
    private var binarySupported = false
    private var replyProxy: JavaScriptReplyProxy? = null
    private var pendingUri: Uri? = null
    private var upload: Upload? = null
    private var awaitingSave: PendingSave? = null
    private val pendingResults = mutableListOf<JSONObject>() // wachten op 'ready' van de web-app
    private var chooserCallback: ValueCallback<Array<Uri>>? = null
    private var currentDoc: CurrentDoc? = null // fix-13: alleen op de hoofdthread
    @Volatile private var persistedUri: Uri? = null // fix-13: alleen op io gewijzigd
    private var mainFrameError = false
    private var warnedOldWebView = false

    private val createDocument =
        registerForActivityResult(ActivityResultContracts.CreateDocument(PDF_MIME)) { uri -> onCreateDocumentResult(uri) }

    private val openDocument =
        registerForActivityResult(ActivityResultContracts.OpenDocument()) { uri -> onOpenDocumentResult(uri) }

    /** Een volledig ontvangen PDF die wacht op de mapkiezer. Overleeft het opnieuw maken van de Activity. */
    private class PendingSave(val id: Int, val name: String, val path: String, val size: Long) {
        fun toJson(): JSONObject = JSONObject().put("id", id).put("name", name).put("path", path).put("size", size)

        companion object {
            fun fromJson(o: JSONObject): PendingSave? {
                val path = o.optString("path")
                if (path.isEmpty()) return null
                return PendingSave(o.optInt("id", -1), o.optString("name", "document.pdf"), path, o.optLong("size", -1))
            }
        }
    }

    private val pendingSaveFile get() = File(cacheDir, "opslaan/wachtend.json")

    // ---------------------------------------------------------------- levenscyclus

    override fun onCreate(savedInstanceState: Bundle?) {
        enableEdgeToEdge(
            statusBarStyle = SystemBarStyle.dark(Color.TRANSPARENT),
            navigationBarStyle = SystemBarStyle.auto(Color.TRANSPARENT, Color.TRANSPARENT),
        )
        super.onCreate(savedInstanceState)
        if (applicationInfo.flags and ApplicationInfo.FLAG_DEBUGGABLE != 0) {
            WebView.setWebContentsDebuggingEnabled(true)
        }
        restorePendingSave(savedInstanceState)
        cleanTempDirs()
        buildLayout()
        configureWebView()
        configureServiceWorkers()
        installBridge()

        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack()
                } else {
                    isEnabled = false
                    onBackPressedDispatcher.onBackPressed()
                    isEnabled = true
                }
            }
        })

        if (savedInstanceState == null) {
            releaseAllPersisted() // fix-13: koude start – er is geen geopend document meer
            handleIntent(intent)
        } else {
            // fix-13: een bestand dat nog op 'ready' wachtte niet kwijtraken (ook na hernoemen bijgewerkt).
            savedInstanceState.getString("wachtendBestand")?.let { pendingUri = Uri.parse(it) }
        }
        webView.loadUrl(START_URL)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        awaitingSave?.let { outState.putString("wachtendeOpslag", it.toJson().toString()) }
        pendingUri?.let { outState.putString("wachtendBestand", it.toString()) } // fix-13
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIntent(intent)
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        // Donkere/lichte modus wisselt zonder herstart (configChanges=uiMode).
        root.setBackgroundColor(ContextCompat.getColor(this, R.color.pdfreader_achtergrond))
        // fix-5: lettergrootte gewijzigd terwijl de app open is (configChanges=fontScale): opnieuw begrenzen.
        if (::webView.isInitialized) {
            webView.settings.textZoom = (newConfig.fontScale * 100).toInt().coerceIn(50, MAX_TEXT_ZOOM)
        }
    }

    override fun onDestroy() {
        chooserCallback?.onReceiveValue(null)
        chooserCallback = null
        upload?.let { up -> io.execute { closeQuietly(up); up.file.delete() } }
        upload = null
        io.shutdown()
        httpCalls.values.forEach { it.cancel(true) } // fix-7
        net.shutdownNow()
        if (::webView.isInitialized) {
            (webView.parent as? ViewGroup)?.removeView(webView)
            webView.destroy()
        }
        super.onDestroy()
    }

    // ---------------------------------------------------------------- opbouw

    private fun buildLayout() {
        root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.pdfreader_achtergrond))
        }
        statusSpacer = View(this).apply {
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.pdfreader_blauw))
        }
        root.addView(statusSpacer, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0))

        val content = FrameLayout(this)
        webContainer = content
        webView = WebView(this)
        content.addView(webView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        errorView = buildErrorView()
        content.addView(errorView, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        root.addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))

        // Edge-to-edge: zelf ruimte maken voor statusbalk, navigatiebalk, camera-uitsparing en toetsenbord.
        ViewCompat.setOnApplyWindowInsetsListener(root) { v, insets ->
            val bars = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            statusSpacer.layoutParams = statusSpacer.layoutParams.apply { height = bars.top }
            v.setPadding(bars.left, 0, bars.right, maxOf(bars.bottom, ime.bottom))
            WindowInsetsCompat.CONSUMED
        }
        setContentView(root)
    }

    private fun buildErrorView(): View {
        val pad = (24 * resources.displayMetrics.density).toInt()
        return LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(pad, pad, pad, pad)
            setBackgroundColor(ContextCompat.getColor(this@MainActivity, R.color.pdfreader_achtergrond))
            visibility = View.GONE
            isClickable = true
            addView(TextView(this@MainActivity).apply {
                setText(R.string.geen_verbinding)
                textSize = 17f
                gravity = Gravity.CENTER
            })
            addView(Button(this@MainActivity).apply {
                setText(R.string.opnieuw)
                setOnClickListener {
                    errorView.visibility = View.GONE
                    if (webView.url.isNullOrEmpty()) webView.loadUrl(START_URL) else webView.reload()
                }
            }, LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT).apply {
                topMargin = pad
            })
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun configureWebView() {
        with(webView.settings) {
            javaScriptEnabled = true
            domStorageEnabled = true // localStorage; IndexedDB en service workers werken standaard
            allowFileAccess = false
            allowContentAccess = false
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            safeBrowsingEnabled = true
            javaScriptCanOpenWindowsAutomatically = false
            setSupportMultipleWindows(false)
            setGeolocationEnabled(false)
            mediaPlaybackRequiresUserGesture = true
            // Zoomen (knijpen) doet de web-app zelf.
            builtInZoomControls = false
            displayZoomControls = false
            setSupportZoom(false)
            // fix-5: Android neemt de systeemlettergrootte over als textZoom (Samsung: tot 200%+).
            // Dat vergroot alle tekst van de web-app, maar niet de vaste maten van knoppen en balken:
            // de labels in de onderbalk liepen daardoor over elkaar. Begrenzen op 115% houdt de app
            // bruikbaar; leesbaarheid van het document zelf komt van zoomen in de PDF (onbegrensd tot 400%).
            if (textZoom > MAX_TEXT_ZOOM) textZoom = MAX_TEXT_ZOOM
        }

        webView.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
                val url = request.url
                if (isAppUrl(url)) return false
                if (request.isForMainFrame) openExternal(url)
                return true
            }

            override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
                mainFrameError = false
                // Nieuwe pagina: oude brug-verbinding en half ontvangen uploads zijn ongeldig.
                replyProxy = null
                abortUpload()
            }

            override fun onPageFinished(view: WebView, url: String?) {
                if (!mainFrameError) errorView.visibility = View.GONE
            }

            override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
                if (request.isForMainFrame) {
                    mainFrameError = true
                    errorView.visibility = View.VISIBLE
                }
            }

            override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
                // WebView-proces gestopt (vaak door Android op de achtergrond, bijv. tijdens de mapkiezer).
                // fix-4: alleen de WebView opnieuw opbouwen, niet de Activity (recreate() gooide de
                // wachtende opslag weg, waardoor een leeg document van 0 KB achterbleef).
                Log.w(TAG, "WebView-renderproces gestopt (crash=${detail.didCrash()}); WebView wordt opnieuw opgebouwd")
                if (view === webView) rebuildWebView() else { (view.parent as? ViewGroup)?.removeView(view); view.destroy() }
                return true
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onShowFileChooser(
                view: WebView,
                filePathCallback: ValueCallback<Array<Uri>>,
                fileChooserParams: WebChromeClient.FileChooserParams,
            ): Boolean {
                chooserCallback?.onReceiveValue(null)
                chooserCallback = null
                if (bridgeSupported) {
                    // Het bestand komt via de brug binnen (zelfde route als "Openen met");
                    // de WebView zelf krijgt geen toegang tot content://-adressen.
                    filePathCallback.onReceiveValue(null)
                } else {
                    chooserCallback = filePathCallback
                }
                try {
                    openDocument.launch(arrayOf(PDF_MIME))
                } catch (e: ActivityNotFoundException) {
                    chooserCallback?.onReceiveValue(null)
                    chooserCallback = null
                    toast(R.string.geen_app)
                }
                return true
            }

            override fun onPermissionRequest(request: PermissionRequest) {
                request.deny() // geen camera, microfoon e.d.
            }

            override fun onGeolocationPermissionsShowPrompt(origin: String?, callback: GeolocationPermissions.Callback) {
                callback.invoke(origin, false, false)
            }
        }
    }

    private fun rebuildWebView() {
        val old = webView
        replyProxy = null
        abortUpload()
        webContainer.removeView(old)
        old.destroy()
        webView = WebView(this)
        webContainer.addView(webView, 0, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT))
        configureWebView()
        installBridge()
        webView.loadUrl(START_URL)
    }

    private fun configureServiceWorkers() {
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_BASIC_USAGE)) return
        val sw = ServiceWorkerControllerCompat.getInstance().serviceWorkerWebSettings
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_CONTENT_ACCESS)) sw.allowContentAccess = false
        if (WebViewFeature.isFeatureSupported(WebViewFeature.SERVICE_WORKER_FILE_ACCESS)) sw.allowFileAccess = false
    }

    private fun installBridge() {
        bridgeSupported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
        binarySupported = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_ARRAY_BUFFER)
        if (!bridgeSupported) {
            if (!warnedOldWebView) toast(R.string.webview_te_oud)
            warnedOldWebView = true
            return
        }
        // Het object PdfReaderAndroid bestaat alleen in pagina's van https://bruindav.github.io.
        WebViewCompat.addWebMessageListener(webView, BRIDGE_NAME, setOf(ORIGIN)) { view, message, sourceOrigin, isMainFrame, proxy ->
            if (!isMainFrame) return@addWebMessageListener
            if (sourceOrigin.scheme != "https" || sourceOrigin.host != HOST || (sourceOrigin.port != -1 && sourceOrigin.port != 443)) {
                return@addWebMessageListener
            }
            val current = view.url?.let { Uri.parse(it) }
            if (current == null || !isAppUrl(current)) return@addWebMessageListener
            onWebMessage(message, proxy)
        }
    }

    // ---------------------------------------------------------------- navigatie

    private fun isAppUrl(url: Uri): Boolean {
        if (url.scheme != "https" || url.host != HOST) return false
        if (url.port != -1 && url.port != 443) return false
        val path = url.path ?: return false
        return path == "/PdfReader" || path.startsWith(PATH_PREFIX)
    }

    private fun openExternal(url: Uri) {
        val scheme = url.scheme?.lowercase() ?: return
        if (scheme !in setOf("https", "http", "mailto", "tel")) return
        try {
            startActivity(Intent(Intent.ACTION_VIEW, url).addCategory(Intent.CATEGORY_BROWSABLE))
        } catch (e: ActivityNotFoundException) {
            toast(R.string.geen_app)
        }
    }

    // ---------------------------------------------------------------- PDF's van buiten

    private fun handleIntent(intent: Intent?) {
        intent ?: return
        val uri: Uri? = when (intent.action) {
            Intent.ACTION_VIEW -> intent.data
            Intent.ACTION_SEND ->
                IntentCompat.getParcelableExtra(intent, Intent.EXTRA_STREAM, Uri::class.java)
                    ?: intent.clipData?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
            else -> null
        }
        if (uri != null) deliverOrQueue(uri)
    }

    private fun onOpenDocumentResult(uri: Uri?) {
        val cb = chooserCallback
        chooserCallback = null
        if (cb != null) {
            cb.onReceiveValue(uri?.let { arrayOf(it) })
            return
        }
        if (uri != null) {
            // fix-13: eigen bestandskiezer – blijvend lees- en (indien mogelijk) schrijfrecht vragen, zodat
            // hernoemen/verwijderen ook werkt. FIFO op io: dit gebeurt vóór het lezen in readAndSend.
            io.execute { takePersisted(uri) }
            deliverOrQueue(uri)
        }
    }

    /** Bewaart het bestand tot de web-app "ready" heeft gemeld (koude start), of stuurt het direct. */
    private fun deliverOrQueue(uri: Uri) {
        pendingUri = uri
        flushPending()
    }

    private fun flushPending() {
        val proxy = replyProxy ?: return
        val uri = pendingUri ?: return
        pendingUri = null
        val id = fileIds.getAndIncrement()
        io.execute { readAndSend(uri, id, proxy) }
    }

    private class Meta(val name: String, val size: Long)

    private fun queryMeta(uri: Uri): Meta {
        var name = ""
        var size = -1L
        if (uri.scheme == "file") {
            val f = File(uri.path ?: "")
            name = f.name
            size = f.length()
        } else {
            try {
                contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use { c ->
                    if (c.moveToFirst()) {
                        val ni = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val si = c.getColumnIndex(OpenableColumns.SIZE)
                        if (ni >= 0 && !c.isNull(ni)) name = c.getString(ni) ?: ""
                        if (si >= 0 && !c.isNull(si)) size = c.getLong(si)
                    }
                }
            } catch (e: Exception) {
                // Sommige apps ondersteunen geen query; naam en grootte blijven dan onbekend.
            }
        }
        if (name.isBlank()) name = uri.lastPathSegment?.substringAfterLast('/') ?: ""
        name = name.replace(Regex("[\\u0000-\\u001f]"), "").take(200)
        if (name.isBlank()) name = "document.pdf"
        return Meta(name, size)
    }

    /** file://-adressen: nooit bestanden uit de eigen app-map of systeemmappen doorgeven. */
    private fun isAllowedFileUri(uri: Uri): Boolean {
        val path = uri.path ?: return false
        return try {
            val f = File(path).canonicalFile
            val own = File(applicationInfo.dataDir).canonicalPath
            val p = f.path
            f.isFile && !p.startsWith("$own/") && !p.startsWith("/proc/") && !p.startsWith("/sys/") &&
                !p.startsWith("/data/data/") && !p.startsWith("/data/user/")
        } catch (e: IOException) {
            false
        }
    }

    /** Draait op de achtergrondthread: leest het bestand in stukken en stuurt die naar de web-app. */
    private fun readAndSend(uri: Uri, id: Int, proxy: JavaScriptReplyProxy) {
        fun fail(code: String) = onMain { postJson(proxy, JSONObject().put("type", "file-error").put("id", id).put("code", code)) }
        try {
            when (uri.scheme) {
                "content" -> Unit
                "file" -> if (!isAllowedFileUri(uri)) { fail("missing"); return }
                else -> { fail("unknown"); return }
            }
            val meta = queryMeta(uri)
            if (meta.size > MAX_BYTES) { fail("too-big"); return }
            val caps = queryCaps(uri) // fix-13
            val input: InputStream = contentResolver.openInputStream(uri) ?: run { fail("missing"); return }
            input.use { ins ->
                onMain {
                    postJson(
                        proxy,
                        JSONObject().put("type", "file-begin").put("id", id).put("name", meta.name).put("size", meta.size)
                            .put("canRename", caps.canRename).put("canDelete", caps.canDelete).put("reason", caps.reason), // fix-13
                    )
                }
                val buf = ByteArray(CHUNK)
                var total = 0L
                while (true) {
                    val n = readFully(ins, buf)
                    if (n <= 0) break
                    total += n
                    if (total > MAX_BYTES) { fail("too-big"); return }
                    val chunk = buf.copyOf(n)
                    onMain { postBytes(proxy, id, chunk) }
                    if (n < buf.size) break
                }
                onMain {
                    currentDoc = CurrentDoc(id, uri, meta.name) // fix-13
                    postJson(proxy, JSONObject().put("type", "file-end").put("id", id))
                }
            }
            // fix-13: blijvend recht alleen voor het huidige document houden.
            persistedUri?.let { old -> if (old != uri) releasePersisted(old) }
        } catch (e: SecurityException) {
            fail("missing")
        } catch (e: FileNotFoundException) {
            fail("missing")
        } catch (e: OutOfMemoryError) {
            fail("too-big")
        } catch (e: Exception) {
            fail("unknown")
        }
    }

    private fun readFully(ins: InputStream, buf: ByteArray): Int {
        var off = 0
        while (off < buf.size) {
            val r = ins.read(buf, off, buf.size - off)
            if (r < 0) break
            off += r
        }
        return off
    }

    /** Voert [block] uit op de hoofdthread en wacht (tegendruk voor grote bestanden). */
    private fun onMain(block: () -> Unit) {
        val latch = CountDownLatch(1)
        mainHandler.post {
            try {
                if (!isDestroyed) block()
            } catch (e: Exception) {
                // Pagina weg of brug verbroken: dit bericht vervalt.
            } finally {
                latch.countDown()
            }
        }
        latch.await(30, TimeUnit.SECONDS)
    }

    private fun postJson(proxy: JavaScriptReplyProxy, obj: JSONObject) {
        proxy.postMessage(obj.toString())
    }

    @SuppressLint("RequiresFeature")
    private fun postBytes(proxy: JavaScriptReplyProxy, id: Int, bytes: ByteArray) {
        if (binarySupported) {
            proxy.postMessage(bytes)
        } else {
            postJson(proxy, JSONObject().put("type", "file-chunk").put("id", id).put("b64", Base64.encodeToString(bytes, Base64.NO_WRAP)))
        }
    }

    // ---------------------------------------------------------------- berichten van de web-app

    @SuppressLint("RequiresFeature")
    private fun onWebMessage(message: WebMessageCompat, proxy: JavaScriptReplyProxy) {
        if (binarySupported && message.type == WebMessageCompat.TYPE_ARRAY_BUFFER) {
            onSaveBytes(message.arrayBuffer)
            return
        }
        val data = message.data ?: return
        val msg = try { JSONObject(data) } catch (e: Exception) { return }
        when (msg.optString("type")) {
            "ready" -> {
                replyProxy = proxy
                abortUpload()
                postJson(proxy, JSONObject().put("type", "hello").put("v", 1).put("binary", binarySupported).put("http", true).put("fileOps", true)) // fix-13: fileOps
                flushResults()
                flushPending()
            }
            "save-begin" -> onSaveBegin(msg, proxy)
            "save-chunk" -> {
                val up = upload ?: return
                if (msg.optInt("id", -1) != up.id) return
                val bytes = try { Base64.decode(msg.optString("b64"), Base64.DEFAULT) } catch (e: IllegalArgumentException) { up.failed = true; return }
                onSaveBytes(bytes)
            }
            "save-end" -> {
                val up = upload ?: return
                if (msg.optInt("id", -1) != up.id) return
                upload = null
                io.execute {
                    closeQuietly(up)
                    val problem = checkUpload(up)
                    mainHandler.post { finishUpload(up, problem) }
                }
            }
            "save-abort" -> {
                val up = upload ?: return
                if (msg.optInt("id", -1) == up.id) abortUpload()
            }
            "http-request" -> onHttpRequest(msg, proxy) // fix-7
            "http-abort" -> httpCalls.remove(msg.optInt("id", -1))?.cancel(true) // fix-7
            "share-text" -> onShareText(msg) // fix-7
            "file-rename" -> onFileRename(msg, proxy) // fix-13
            "file-delete" -> onFileDelete(msg, proxy) // fix-13
        }
    }

    // ---------------------------------------------------------------- fix-13: hernoemen en verwijderen

    /** Draait op io. Mag het document hernoemd/verwijderd worden? Alleen document-URI's met schrijfrecht. */
    private fun queryCaps(uri: Uri): Caps {
        try {
            if (uri.scheme != "content") return Caps(false, false, "other-app")
            if (!DocumentsContract.isDocumentUri(this, uri)) return Caps(false, false, "other-app")
            val write = checkCallingOrSelfUriPermission(uri, Intent.FLAG_GRANT_WRITE_URI_PERMISSION) ==
                PackageManager.PERMISSION_GRANTED
            if (!write) return Caps(false, false, "other-app")
            var flags = 0
            contentResolver.query(uri, arrayOf(DocumentsContract.Document.COLUMN_FLAGS), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val i = c.getColumnIndex(DocumentsContract.Document.COLUMN_FLAGS)
                    if (i >= 0 && !c.isNull(i)) flags = c.getInt(i)
                }
            }
            val rename = (flags and DocumentsContract.Document.FLAG_SUPPORTS_RENAME) != 0
            val delete = (flags and DocumentsContract.Document.FLAG_SUPPORTS_DELETE) != 0
            return Caps(rename, delete, if (rename || delete) "ok" else "read-only")
        } catch (e: Exception) {
            Log.w(TAG, "Mogelijkheden van document onbekend: ${e.javaClass.simpleName}")
            return Caps(false, false, "unknown")
        }
    }

    /** Draait op io. */
    private fun takePersisted(uri: Uri) {
        val rw = Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION
        try {
            contentResolver.takePersistableUriPermission(uri, rw)
            persistedUri = uri
            return
        } catch (e: SecurityException) {
            // Geen schrijfrecht beschikbaar: dan alleen lezen (hernoemen/verwijderen kan dan niet).
        }
        try {
            contentResolver.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            persistedUri = uri
        } catch (e: SecurityException) {
            // Aanbieder geeft geen blijvend recht: het tijdelijke recht van de kiezer geldt.
        }
    }

    /** Draait op io. */
    private fun releasePersisted(uri: Uri) {
        try {
            contentResolver.releasePersistableUriPermission(
                uri, Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_WRITE_URI_PERMISSION,
            )
        } catch (e: SecurityException) {
            // al ingetrokken (bijv. door hernoemen/verwijderen)
        }
        if (persistedUri == uri) persistedUri = null
    }

    private fun releaseAllPersisted() {
        io.execute {
            try {
                for (p in contentResolver.persistedUriPermissions) releasePersisted(p.uri)
            } catch (e: Exception) {
                Log.w(TAG, "Oude bestandsrechten loslaten mislukt: ${e.javaClass.simpleName}")
            }
            persistedUri = null
        }
    }

    private fun replyFileOp(proxy: JavaScriptReplyProxy, type: String, id: Int, status: String, name: String?) {
        val obj = JSONObject().put("type", type).put("id", id).put("status", status)
        if (name != null) obj.put("name", name)
        try {
            if (!isDestroyed) postJson(replyProxy ?: proxy, obj)
        } catch (e: Exception) {
            // Pagina weg: de web-app wacht niet meer op dit antwoord.
        }
    }

    private fun onFileRename(msg: JSONObject, proxy: JavaScriptReplyProxy) {
        val id = msg.optInt("id", -1)
        if (id < 0) return
        val cur = currentDoc
        if (cur == null || msg.optInt("fileId", -1) != cur.id) {
            replyFileOp(proxy, "rename-result", id, "stale", null); return
        }
        val name = validRenameName(msg.optString("name"))
        if (name == null) { replyFileOp(proxy, "rename-result", id, "invalid-name", cur.name); return }
        if (name == cur.name) { replyFileOp(proxy, "rename-result", id, "ok", cur.name); return }
        io.execute {
            var status = "error"
            var newUri: Uri? = null
            var newName = cur.name
            try {
                if (!queryCaps(cur.uri).canRename) {
                    status = "not-allowed"
                } else {
                    val out = DocumentsContract.renameDocument(contentResolver, cur.uri, name)
                    if (out != null) {
                        newUri = out
                        newName = queryMeta(out).name
                        status = "ok"
                    }
                }
            } catch (e: FileNotFoundException) {
                status = "missing"
            } catch (e: SecurityException) {
                status = "not-allowed"
            } catch (e: Exception) {
                Log.w(TAG, "Hernoemen mislukt: ${e.javaClass.simpleName}")
                status = "error"
            }
            val renamed = newUri
            if (renamed != null && persistedUri == cur.uri) {
                // Oud recht is door de aanbieder ingetrokken; het nieuwe (tijdelijke) recht proberen vast te houden.
                persistedUri = null
                takePersisted(renamed)
            }
            mainHandler.post {
                if (renamed != null) {
                    val c = currentDoc
                    if (c != null && c.id == cur.id) currentDoc = CurrentDoc(c.id, renamed, newName)
                    if (pendingUri == cur.uri) pendingUri = renamed
                }
                replyFileOp(proxy, "rename-result", id, status, newName)
            }
        }
    }

    private fun onFileDelete(msg: JSONObject, proxy: JavaScriptReplyProxy) {
        val id = msg.optInt("id", -1)
        if (id < 0) return
        val cur = currentDoc
        if (cur == null || msg.optInt("fileId", -1) != cur.id) {
            replyFileOp(proxy, "delete-result", id, "stale", null); return
        }
        io.execute {
            val status = try {
                if (!queryCaps(cur.uri).canDelete) "not-allowed"
                else if (DocumentsContract.deleteDocument(contentResolver, cur.uri)) "ok"
                else "error"
            } catch (e: FileNotFoundException) {
                "missing"
            } catch (e: SecurityException) {
                "not-allowed"
            } catch (e: Exception) {
                Log.w(TAG, "Verwijderen mislukt: ${e.javaClass.simpleName}")
                "error"
            }
            if (status == "ok" || status == "missing") {
                if (persistedUri == cur.uri) releasePersisted(cur.uri)
            }
            mainHandler.post {
                if (status == "ok" || status == "missing") {
                    val c = currentDoc
                    if (c != null && c.id == cur.id) currentDoc = null
                    if (pendingUri == cur.uri) pendingUri = null
                }
                replyFileOp(proxy, "delete-result", id, status, null)
            }
        }
    }

    // ---------------------------------------------------------------- fix-7: AI-verzoeken en tekst delen

    private fun onHttpRequest(msg: JSONObject, proxy: JavaScriptReplyProxy) {
        val id = msg.optInt("id", -1)
        if (id < 0) return
        fun reply(obj: JSONObject) = mainHandler.post {
            httpCalls.remove(id)
            try { if (!isDestroyed) postJson(proxy, obj.put("id", id)) } catch (e: Exception) { /* pagina weg */ }
        }
        fun fail(code: String) = reply(JSONObject().put("type", "http-error").put("code", code))

        val url = msg.optString("url")
        val body = msg.optString("body")
        val headers = msg.optJSONObject("headers")
        if (url !in AI_URLS || headers == null) { fail("refused"); return }
        if (body.isEmpty() || body.length > AI_MAX_REQUEST) { fail("refused"); return }
        val hdrs = mutableMapOf<String, String>()
        for (k in headers.keys()) {
            val name = k.lowercase()
            if (name == "anthropic-dangerous-direct-browser-access") continue // alleen nodig in de browser
            if (name !in AI_HEADERS) { fail("refused"); return }
            val v = headers.optString(k)
            if (v.isEmpty() || v.length > 512 || v.any { it == '\r' || it == '\n' }) { fail("refused"); return }
            hdrs[name] = v
        }
        val timeout = msg.optInt("timeoutMs", 120_000).coerceIn(5_000, AI_MAX_TIMEOUT)

        httpCalls[id] = net.submit(Runnable {
            var conn: HttpsURLConnection? = null
            try {
                conn = (URL(url).openConnection() as? HttpsURLConnection) ?: run { fail("refused"); return@Runnable }
                conn.requestMethod = "POST"
                conn.instanceFollowRedirects = false
                conn.useCaches = false
                conn.connectTimeout = AI_CONNECT_TIMEOUT
                conn.readTimeout = timeout
                conn.doOutput = true
                for ((k, v) in hdrs) conn.setRequestProperty(k, v)
                val bytes = body.toByteArray(Charsets.UTF_8)
                conn.setFixedLengthStreamingMode(bytes.size)
                conn.outputStream.use { it.write(bytes) }
                val status = conn.responseCode
                val stream = (if (status >= 400) conn.errorStream else conn.inputStream)
                val out = ByteArrayOutputStream()
                var tooBig = false
                stream?.use { ins ->
                    val buf = ByteArray(16 * 1024)
                    while (true) {
                        if (Thread.currentThread().isInterrupted) return@Runnable
                        val n = ins.read(buf)
                        if (n < 0) break
                        if (out.size() + n > AI_MAX_RESPONSE) { tooBig = true; break }
                        out.write(buf, 0, n)
                    }
                }
                if (tooBig) { fail("too-big"); return@Runnable }
                reply(
                    JSONObject().put("type", "http-response").put("status", status)
                        .put("body", out.toString("UTF-8"))
                        .put("retryAfter", conn.getHeaderField("retry-after") ?: ""),
                )
            } catch (e: SocketTimeoutException) {
                fail("timeout")
            } catch (e: UnknownHostException) {
                fail("offline")
            } catch (e: java.io.InterruptedIOException) {
                // geannuleerd via http-abort: geen antwoord meer nodig
            } catch (e: IOException) {
                // Geen details loggen (kunnen adres/headers bevatten); alleen het soort fout.
                Log.w(TAG, "AI-verzoek mislukt: ${e.javaClass.simpleName}")
                fail("offline")
            } catch (e: Exception) {
                Log.w(TAG, "AI-verzoek mislukt: ${e.javaClass.simpleName}")
                fail("error")
            } finally {
                conn?.disconnect()
            }
        })
    }

    private fun onShareText(msg: JSONObject) {
        val text = msg.optString("text").take(100_000)
        if (text.isBlank()) return
        val title = msg.optString("title").replace(Regex("[\\u0000-\\u001f]"), "").take(200)
        try {
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
                if (title.isNotBlank()) putExtra(Intent.EXTRA_SUBJECT, title)
            }
            startActivity(Intent.createChooser(send, getString(R.string.delen_tekst_titel)))
        } catch (e: ActivityNotFoundException) {
            toast(R.string.geen_app)
        }
    }

    private fun onSaveBegin(msg: JSONObject, proxy: JavaScriptReplyProxy) {
        replyProxy = proxy
        abortUpload()
        val id = msg.optInt("id", -1)
        if (id < 0) return
        val action = msg.optString("action")
        val size = msg.optLong("size", -1)
        val name = safePdfName(msg.optString("name"))
        if (action != "save" && action != "share") { replySave(id, "error", name); return }
        if (size > MAX_BYTES) { replySave(id, "too-big", name); return }
        if (size <= 0) { replySave(id, "empty", name); return }
        try {
            val dir = File(cacheDir, if (action == "share") "delen/$id" else "opslaan").apply { mkdirs() }
            val file = if (action == "share") File(dir, name) else File.createTempFile("upload-", ".pdf", dir)
            upload = Upload(id, name, action, size, file, FileOutputStream(file))
        } catch (e: IOException) {
            Log.w(TAG, "Tijdelijk bestand maken mislukt", e)
            replySave(id, "error", name)
        }
    }

    private fun onSaveBytes(bytes: ByteArray) {
        val up = upload ?: return
        up.written += bytes.size
        if (up.written > MAX_BYTES) { up.tooBig = true; return }
        if (up.failed || up.tooBig) return
        io.execute {
            if (up.failed || up.tooBig) return@execute
            try {
                up.out.write(bytes)
            } catch (e: IOException) {
                Log.w(TAG, "Schrijven naar tijdelijk bestand mislukt", e)
                up.failed = true
            }
        }
    }

    /** Draait op io na het sluiten: null = in orde, anders de foutcode voor de web-app. */
    private fun checkUpload(up: Upload): String? {
        if (up.tooBig) return "too-big"
        if (up.failed) return "error"
        val len = up.file.length()
        if (len == 0L) return "empty"
        if (len != up.size || up.written != up.size) {
            Log.w(TAG, "Onvolledige overdracht: opgegeven ${up.size}, ontvangen ${up.written}, op schijf $len")
            return "incomplete"
        }
        if (!startsWithPdfMagic(up.file)) return "not-pdf"
        return null
    }

    private fun startsWithPdfMagic(file: File): Boolean = try {
        file.inputStream().use { ins ->
            val head = ByteArray(1024)
            val n = readFully(ins, head)
            String(head, 0, n, Charsets.ISO_8859_1).contains("%PDF-")
        }
    } catch (e: IOException) {
        false
    }

    private fun finishUpload(up: Upload, problem: String?) {
        if (problem != null) {
            up.file.delete()
            replySave(up.id, problem, up.name)
            return
        }
        when (up.action) {
            "save" -> {
                awaitingSave?.let { old -> File(old.path).delete(); replySave(old.id, "cancelled", old.name) }
                val pending = PendingSave(up.id, up.name, up.file.absolutePath, up.size)
                awaitingSave = pending
                persistPendingSave(pending)
                try {
                    createDocument.launch(up.name)
                } catch (e: ActivityNotFoundException) {
                    clearPendingSave()
                    up.file.delete()
                    replySave(up.id, "error", up.name)
                }
            }
            "share" -> {
                try {
                    val uri = FileProvider.getUriForFile(this, "$packageName.files", up.file)
                    val send = Intent(Intent.ACTION_SEND).apply {
                        type = PDF_MIME
                        putExtra(Intent.EXTRA_STREAM, uri)
                        clipData = ClipData.newRawUri(up.name, uri)
                        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(Intent.createChooser(send, getString(R.string.delen_titel)))
                    replySave(up.id, "shared", up.name)
                } catch (e: Exception) {
                    Log.w(TAG, "Delen mislukt", e)
                    up.file.delete()
                    replySave(up.id, "error", up.name)
                }
            }
        }
    }

    private fun onCreateDocumentResult(uri: Uri?) {
        val pending = awaitingSave
        awaitingSave = null
        clearPendingSave()
        if (pending == null) {
            // Niets meer te schrijven (zou niet mogen gebeuren): geen leeg document achterlaten.
            if (uri != null) {
                Log.w(TAG, "Mapkiezer gaf een document terug, maar er wacht geen opslag; leeg document wordt verwijderd")
                io.execute { deleteDocumentQuietly(uri) }
                queueResult(JSONObject().put("type", "save-result").put("id", -1).put("status", "lost"))
            }
            return
        }
        val src = File(pending.path)
        if (uri == null) {
            src.delete()
            replySave(pending.id, "cancelled", pending.name)
            return
        }
        io.execute {
            val status = try {
                if (!src.isFile || src.length() == 0L || src.length() != pending.size) {
                    Log.w(TAG, "Tijdelijk bestand ontbreekt of klopt niet (${src.length()} van ${pending.size} bytes)")
                    deleteDocumentQuietly(uri)
                    "lost"
                } else if (writeToDocument(uri, src, pending.size)) {
                    "saved"
                } else {
                    deleteDocumentQuietly(uri)
                    "write-failed"
                }
            } catch (e: Exception) {
                Log.w(TAG, "Opslaan in gekozen map mislukt", e)
                deleteDocumentQuietly(uri)
                "write-failed"
            } finally {
                src.delete()
            }
            mainHandler.post { replySave(pending.id, status, pending.name) }
        }
    }

    /** Draait op io. Schrijft [src] naar het document en controleert daarna de grootte. */
    private fun writeToDocument(uri: Uri, src: File, expected: Long): Boolean {
        val pfd: ParcelFileDescriptor = try {
            contentResolver.openFileDescriptor(uri, "wt")
        } catch (e: Exception) {
            Log.w(TAG, "Modus \"wt\" niet ondersteund, val terug op \"w\"", e)
            null
        } ?: contentResolver.openFileDescriptor(uri, "w") ?: return false

        ParcelFileDescriptor.AutoCloseOutputStream(pfd).use { out ->
            src.inputStream().use { it.copyTo(out, CHUNK) }
            out.flush()
            try {
                out.fd.sync()
            } catch (e: IOException) {
                // Sommige aanbieders (pipes, cloud) ondersteunen sync niet.
                Log.w(TAG, "sync niet mogelijk", e)
            }
        }

        val actual = documentSize(uri)
        if (actual != null && actual != expected) {
            Log.w(TAG, "Grootte na schrijven klopt niet: $actual in plaats van $expected")
            return false
        }
        return true
    }

    /** Grootte van het document: eerst via de bestandsdescriptor, anders via de metadata. null = onbekend. */
    private fun documentSize(uri: Uri): Long? {
        try {
            contentResolver.openFileDescriptor(uri, "r")?.use { p ->
                val st = p.statSize
                if (st >= 0) return st
            }
        } catch (e: Exception) {
            Log.w(TAG, "statSize niet beschikbaar", e)
        }
        try {
            contentResolver.query(uri, arrayOf(OpenableColumns.SIZE), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val i = c.getColumnIndex(OpenableColumns.SIZE)
                    // 0 via metadata kan bij cloudopslag "nog niet bekend" betekenen: dan niet afkeuren.
                    if (i >= 0 && !c.isNull(i) && c.getLong(i) > 0) return c.getLong(i)
                }
            }
        } catch (e: Exception) {
            Log.w(TAG, "Grootte opvragen mislukt", e)
        }
        return null
    }

    private fun deleteDocumentQuietly(uri: Uri) {
        try {
            if (!DocumentsContract.deleteDocument(contentResolver, uri)) Log.w(TAG, "Leeg document niet verwijderd")
        } catch (e: Exception) {
            Log.w(TAG, "Leeg document verwijderen mislukt", e)
        }
    }

    private fun persistPendingSave(p: PendingSave) {
        try {
            pendingSaveFile.parentFile?.mkdirs()
            pendingSaveFile.writeText(p.toJson().toString())
        } catch (e: IOException) {
            Log.w(TAG, "Wachtende opslag bewaren mislukt", e)
        }
    }

    private fun clearPendingSave() {
        pendingSaveFile.delete()
    }

    /** Na het opnieuw maken van de Activity (of het proces): wachtende opslag terugzetten. */
    private fun restorePendingSave(state: Bundle?) {
        val json = state?.getString("wachtendeOpslag")
            ?: try { if (pendingSaveFile.isFile) pendingSaveFile.readText() else null } catch (e: IOException) { null }
            ?: return
        val p = try { PendingSave.fromJson(JSONObject(json)) } catch (e: Exception) { null } ?: return
        val f = File(p.path)
        val dir = File(cacheDir, "opslaan").canonicalFile
        if (f.isFile && f.canonicalFile.parentFile == dir) {
            awaitingSave = p
            Log.w(TAG, "Wachtende opslag hersteld na opnieuw starten (id ${p.id})")
        } else {
            clearPendingSave()
        }
    }

    private fun replySave(id: Int, status: String, name: String) {
        queueResult(JSONObject().put("type", "save-result").put("id", id).put("status", status).put("name", name))
    }

    /** Stuurt een resultaat naar de web-app; is die er (nog) niet, dan na de volgende 'ready'. */
    private fun queueResult(obj: JSONObject) {
        val proxy = replyProxy
        if (proxy != null) {
            try {
                postJson(proxy, obj)
                return
            } catch (e: Exception) {
                Log.w(TAG, "Resultaat versturen mislukt; wacht op web-app", e)
            }
        }
        pendingResults.add(obj)
    }

    private fun flushResults() {
        val proxy = replyProxy ?: return
        val list = pendingResults.toList()
        pendingResults.clear()
        for (o in list) {
            try { postJson(proxy, o) } catch (e: Exception) { pendingResults.add(o) }
        }
    }

    private fun abortUpload() {
        val up = upload ?: return
        upload = null
        io.execute {
            closeQuietly(up)
            up.file.delete()
        }
    }

    private fun closeQuietly(up: Upload) {
        try { up.out.close() } catch (e: IOException) { up.failed = true }
    }

    private fun safePdfName(raw: String): String {
        var base = raw.replace(Regex("[\\\\/:*?\"<>|\\u0000-\\u001f]"), "-").trim().trim('.')
        if (base.lowercase().endsWith(".pdf")) base = base.dropLast(4)
        base = base.take(180).trim()
        if (base.isEmpty()) base = "document"
        return "$base.pdf"
    }

    private fun cleanTempDirs() {
        // Oude tijdelijke bestanden van een vorige sessie opruimen, behalve een wachtende opslag.
        val keep = awaitingSave?.let { File(it.path).absolutePath }
        io.execute {
            File(cacheDir, "opslaan").listFiles()?.forEach { f ->
                if (f.absolutePath != keep && f.name != pendingSaveFile.name) f.deleteRecursively()
            }
            if (keep == null) pendingSaveFile.delete()
            File(cacheDir, "delen").deleteRecursively()
        }
    }

    private fun toast(res: Int) {
        Toast.makeText(this, res, Toast.LENGTH_LONG).show()
    }
}
