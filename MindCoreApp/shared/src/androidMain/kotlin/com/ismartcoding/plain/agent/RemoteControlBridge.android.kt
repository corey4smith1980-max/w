package com.ismartcoding.plain.agent

import android.content.Context
import com.ismartcoding.plain.appContextOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

actual object RemoteControlBridge {
    private const val PREFS_NAME = "mindcore_remote_control"
    private const val KEY_ENABLED = "enabled"
    private const val KEY_ID_SERVER = "id_server"
    private const val KEY_ID_PORT = "id_port"
    private const val KEY_RELAY_SERVER = "relay_server"
    private const val KEY_RELAY_PORT = "relay_port"
    private const val KEY_API_URL = "api_url"
    private const val KEY_CDAP_WS_URL = "cdap_ws_url"
    private const val KEY_SERVER_PUBLIC_KEY = "server_public_key"

    actual val supported: Boolean = true

    private var buildDefaults = RemoteControlConfig()
    private val _config = MutableStateFlow(loadConfig())
    actual val config: StateFlow<RemoteControlConfig> = _config.asStateFlow()

    actual fun update(config: RemoteControlConfig): String? {
        if (config.enabled) {
            val validationError = config.validationError()
            if (validationError != null) return validationError
        }
        persist(config)
        applyConfig(config)
        if (config.enabled) {
            appContextOrNull?.let(MindCoreRemoteAgent::reconnectNow)
        }
        return null
    }

    actual fun setEnabled(enabled: Boolean): String? {
        val current = _config.value
        if (enabled) {
            val validationError = current.validationError()
            if (validationError != null) return validationError
        }

        val next = current.copy(enabled = enabled)
        persist(next)
        _config.value = next
        applyConfig(next)

        val context = appContextOrNull ?: return "Application context is unavailable."
        if (enabled) {
            MindCoreAgentService.start(context)
        } else {
            MindCoreAgentService.stop(context)
        }
        return null
    }

    actual fun stop() {
        val context = appContextOrNull ?: return
        MindCoreAgentService.stop(context)
    }

    fun loadConfig(): RemoteControlConfig {
        val context = appContextOrNull ?: return RemoteControlConfig()
        val prefs = context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
        val hasSavedEnabled = prefs.contains(KEY_ENABLED)
        return RemoteControlConfig(
            enabled = if (hasSavedEnabled) prefs.getBoolean(KEY_ENABLED, false) else buildDefaults.enabled,
            idServer = prefs.getString(KEY_ID_SERVER, buildDefaults.idServer).orEmpty(),
            idPort = prefs.getInt(KEY_ID_PORT, buildDefaults.idPort),
            relayServer = prefs.getString(KEY_RELAY_SERVER, buildDefaults.relayServer).orEmpty(),
            relayPort = prefs.getInt(KEY_RELAY_PORT, buildDefaults.relayPort),
            apiUrl = prefs.getString(KEY_API_URL, buildDefaults.apiUrl).orEmpty(),
            cdapWsUrl = prefs.getString(KEY_CDAP_WS_URL, buildDefaults.cdapWsUrl).orEmpty(),
            serverPublicKey = prefs.getString(KEY_SERVER_PUBLIC_KEY, buildDefaults.serverPublicKey).orEmpty(),
        )
    }

    fun configureBuildDefaults(config: RemoteControlConfig) {
        buildDefaults = config
    }

    fun applyStoredConfig() {
        var config = loadConfig()
        if (config.enabled && config.validationError() != null) {
            config = config.copy(enabled = false)
            persist(config)
        }
        _config.value = config
        applyConfig(config)
    }

    private fun persist(config: RemoteControlConfig) {
        val context = appContextOrNull ?: return
        context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit()
            .putBoolean(KEY_ENABLED, config.enabled)
            .putString(KEY_ID_SERVER, config.idServer.trim())
            .putInt(KEY_ID_PORT, config.idPort)
            .putString(KEY_RELAY_SERVER, config.relayServer.trim())
            .putInt(KEY_RELAY_PORT, config.relayPort)
            .putString(KEY_API_URL, config.apiUrl.trim().trimEnd('/'))
            .putString(KEY_CDAP_WS_URL, config.cdapWsUrl.trim())
            .putString(KEY_SERVER_PUBLIC_KEY, config.serverPublicKey.trim())
            .apply()
        _config.value = config
    }

    private fun applyConfig(config: RemoteControlConfig) {
        MindCoreAgentConfig.configure(
            idServer = config.idServer,
            idPort = config.idPort,
            relayServer = config.relayServer,
            relayPort = config.relayPort,
            apiUrl = config.apiUrl,
            cdapWsUrl = config.cdapWsUrl,
            serverPublicKey = config.serverPublicKey,
            appVersion = com.ismartcoding.plain.platform.system.getAppVersion(),
        )
    }

}
