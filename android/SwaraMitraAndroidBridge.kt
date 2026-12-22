package com.swaramitra.app.telephony

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.location.Location
import android.location.LocationListener
import android.location.LocationManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.Looper
import android.telephony.TelephonyManager
import android.webkit.JavascriptInterface
import android.webkit.WebView
import androidx.core.content.ContextCompat
import org.json.JSONObject

/**
 * Native Android WebView bridge for SwaraMitra offline assistive communication app.
 *
 * Provides:
 *  - Native Android GPS location retrieval (LocationManager) with freshness & accuracy checks.
 *  - Safe offline SMS composer fallback via ACTION_SENDTO (smsto: URI) — no SEND_SMS permission required.
 *  - Safe phone dialer fallback via ACTION_DIAL (tel: URI) — no CALL_PHONE permission required.
 *  - SIM/network hardware status checks via TelephonyManager.
 *
 * NOTE: Automated remote emergency SMS and outbound voice calls are handled by the
 * SwaraMitra backend (MSG91 / Exotel) when online. Do NOT use Android's restricted
 * CALL_PHONE / SEND_SMS permissions as a workaround for provider restrictions.
 *
 * Required AndroidManifest.xml entries:
 *   <uses-permission android:name="android.permission.INTERNET" />
 *   <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
 *   <uses-permission android:name="android.permission.ACCESS_FINE_LOCATION" />
 *   <uses-permission android:name="android.permission.ACCESS_COARSE_LOCATION" />
 *   <uses-feature android:name="android.hardware.telephony" android:required="false" />
 *   <uses-feature android:name="android.hardware.location.gps" android:required="false" />
 */
class SwaraMitraAndroidBridge(
    private val activity: Activity,
    private val webView: WebView
) {
    companion object {
        private val PHONE_REGEX = Regex("^\\+?\\d{7,15}$")
        private const val MAX_LOCATION_AGE_MS = 5 * 60 * 1000L
    }

    private var activeLocationListener: LocationListener? = null

    private fun sanitizePhone(raw: String?): String {
        if (raw.isNullOrBlank()) return ""
        val trimmed = raw.trim()
        val hasPlus = trimmed.startsWith("+")
        val digits = trimmed.replace(Regex("[^0-9]"), "")
        return if (hasPlus) "+$digits" else digits
    }

    private fun isValidPhone(cleanPhone: String): Boolean = PHONE_REGEX.matches(cleanPhone)

    private fun hasPermission(permission: String): Boolean {
        return ContextCompat.checkSelfPermission(activity, permission) == PackageManager.PERMISSION_GRANTED
    }

    private fun hasTelephonyHardware(): Boolean {
        return activity.packageManager.hasSystemFeature(PackageManager.FEATURE_TELEPHONY)
    }

    @JavascriptInterface
    fun getTelephonyStatus(): String {
        val tm = activity.getSystemService(Context.TELEPHONY_SERVICE) as? TelephonyManager
        val hasHardware = hasTelephonyHardware()
        val simState = tm?.simState ?: TelephonyManager.SIM_STATE_ABSENT
        val hasSim = hasHardware && simState == TelephonyManager.SIM_STATE_READY
        val hasNetwork = hasSim && (tm?.networkOperator?.isNotEmpty() == true)
        val hasLocationPermission = hasPermission(Manifest.permission.ACCESS_FINE_LOCATION) ||
            hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)

        val json = JSONObject().apply {
            put("isNative", true)
            put("hasSim", hasSim)
            put("hasNetwork", hasNetwork)
            put("hasSmsPermission", false) // Automated SMS uses secure backend; native fallback uses ACTION_SENDTO
            put("hasCallPermission", false) // Automated calls use secure backend; native fallback uses ACTION_DIAL
            put("hasLocationPermission", hasLocationPermission)
            put("canPlaceCalls", hasHardware && hasSim)
        }
        return json.toString()
    }

    /**
     * Requests a fresh GPS/network location fix using Android's native LocationManager.
     * Never returns stale cached coordinates older than 5 minutes as current location.
     * Delivers result to window.SwaraMitraOnLocationResult(jsonString).
     */
    @SuppressLint("MissingPermission")
    @JavascriptInterface
    fun requestCurrentLocation() {
        val hasFine = hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)
        val hasCoarse = hasPermission(Manifest.permission.ACCESS_COARSE_LOCATION)
        if (!hasFine && !hasCoarse) {
            emitLocationResult(JSONObject().apply {
                put("status", "denied")
                put("error", "Location permission not granted.")
            })
            return
        }

        val lm = activity.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        if (lm == null) {
            emitLocationResult(JSONObject().apply {
                put("status", "unavailable")
                put("error", "Location service unavailable.")
            })
            return
        }

        val gpsEnabled = try { lm.isProviderEnabled(LocationManager.GPS_PROVIDER) } catch (_: Exception) { false }
        val netEnabled = try { lm.isProviderEnabled(LocationManager.NETWORK_PROVIDER) } catch (_: Exception) { false }
        if (!gpsEnabled && !netEnabled) {
            emitLocationResult(JSONObject().apply {
                put("status", "unavailable")
                put("error", "GPS and network location are disabled.")
            })
            return
        }

        val provider = if (gpsEnabled && hasFine) LocationManager.GPS_PROVIDER else LocationManager.NETWORK_PROVIDER

        // Check if a fresh recent fix (<5 min) is already available
        val recent = try { lm.getLastKnownLocation(provider) } catch (_: Exception) { null }
        if (recent != null && (System.currentTimeMillis() - recent.time) <= MAX_LOCATION_AGE_MS) {
            emitLocationFix(recent)
        }

        activity.runOnUiThread {
            stopLocationUpdates()
            val listener = object : LocationListener {
                override fun onLocationChanged(location: Location) {
                    emitLocationFix(location)
                }
                @Deprecated("Deprecated in Android API")
                override fun onStatusChanged(provider: String?, status: Int, extras: Bundle?) {}
                override fun onProviderDisabled(provider: String) {
                    emitLocationResult(JSONObject().apply {
                        put("status", "unavailable")
                        put("error", "Location provider disabled.")
                    })
                }
            }
            activeLocationListener = listener
            try {
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                    lm.getCurrentLocation(provider, null, activity.mainExecutor) { loc ->
                        if (loc != null) emitLocationFix(loc)
                    }
                }
                lm.requestLocationUpdates(provider, 10000L, 10f, listener, Looper.getMainLooper())
            } catch (e: Exception) {
                emitLocationResult(JSONObject().apply {
                    put("status", "unavailable")
                    put("error", e.message ?: "Failed to request location updates.")
                })
            }
        }
    }

    @JavascriptInterface
    fun stopLocationUpdates() {
        val listener = activeLocationListener ?: return
        val lm = activity.getSystemService(Context.LOCATION_SERVICE) as? LocationManager
        try {
            lm?.removeUpdates(listener)
        } catch (_: Exception) {}
        activeLocationListener = null
    }

    /**
     * Safe offline SMS fallback via ACTION_SENDTO and smsto: URI.
     * Requires zero dangerous permissions and preserves literal '+' in phone numbers.
     */
    @JavascriptInterface
    fun openSmsComposer(rawPhone: String?, message: String?): Boolean {
        val cleanPhone = sanitizePhone(rawPhone)
        if (!isValidPhone(cleanPhone)) return false

        val intent = Intent(Intent.ACTION_SENDTO).apply {
            data = Uri.parse("smsto:$cleanPhone")
            putExtra("sms_body", message ?: "")
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            if (intent.resolveActivity(activity.packageManager) != null) {
                activity.startActivity(intent)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    /**
     * Safe phone dialer fallback via ACTION_DIAL.
     * Requires zero dangerous permissions and never claims a call is connected.
     */
    @JavascriptInterface
    fun openDialer(rawPhone: String?): Boolean {
        val cleanPhone = sanitizePhone(rawPhone)
        if (!isValidPhone(cleanPhone)) return false

        val intent = Intent(Intent.ACTION_DIAL, Uri.parse("tel:$cleanPhone")).apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        return try {
            if (intent.resolveActivity(activity.packageManager) != null) {
                activity.startActivity(intent)
                true
            } else {
                false
            }
        } catch (_: Exception) {
            false
        }
    }

    fun cleanup() {
        stopLocationUpdates()
    }

    private fun emitLocationFix(location: Location) {
        emitLocationResult(JSONObject().apply {
            put("status", "active")
            put("latitude", location.latitude)
            put("longitude", location.longitude)
            put("accuracy", location.accuracy.toInt())
            put("timestamp", location.time)
        })
    }

    private fun emitLocationResult(payload: JSONObject) {
        val quoted = JSONObject.quote(payload.toString())
        activity.runOnUiThread {
            webView.evaluateJavascript(
                "window.SwaraMitraOnLocationResult && window.SwaraMitraOnLocationResult($quoted);",
                null
            )
        }
    }
}