package ru.sellerwms.tsd

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.Build
import android.os.Bundle
import android.webkit.WebView
import android.widget.Button
import android.widget.EditText
import androidx.appcompat.app.AppCompatActivity
import org.json.JSONObject

class MainActivity : AppCompatActivity() {
    private lateinit var webView: WebView

    private val scanReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            val code = extractScan(intent) ?: return
            val quoted = JSONObject.quote(code)
            webView.evaluateJavascript("window.__onHardwareScan && window.__onHardwareScan($quoted)", null)
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.activity_main)
        webView = findViewById(R.id.web)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true

        val preferences = getSharedPreferences("tsd", MODE_PRIVATE)
        val urlField = findViewById<EditText>(R.id.serverUrl)
        urlField.setText(preferences.getString("url", "http://10.0.2.2:5174/"))
        findViewById<Button>(R.id.open).setOnClickListener {
            val url = urlField.text.toString().trim()
            preferences.edit().putString("url", url).apply()
            webView.loadUrl(url)
        }
        webView.loadUrl(urlField.text.toString())
    }

    override fun onResume() {
        super.onResume()
        val filter = IntentFilter().apply {
            addAction("com.android.server.scannerservice.broadcast")
            addAction("android.intent.ACTION_DECODE_DATA")
            addAction("nlscan.action.SCANNER_RESULT")
            addAction("com.symbol.datawedge.api.RESULT_ACTION")
            addAction("scan.rcv.message")
        }
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(scanReceiver, filter, RECEIVER_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(scanReceiver, filter)
        }
    }

    override fun onPause() {
        unregisterReceiver(scanReceiver)
        super.onPause()
    }

    private fun extractScan(intent: Intent?): String? {
        if (intent == null) return null
        val keys = listOf(
            "scannerdata",
            "barcode_string",
            "com.symbol.datawedge.data_string",
            "SCAN_BARCODE1",
            "data",
            "barcode"
        )
        return keys.firstNotNullOfOrNull { key -> intent.getStringExtra(key)?.takeIf { it.isNotBlank() } }
    }
}
