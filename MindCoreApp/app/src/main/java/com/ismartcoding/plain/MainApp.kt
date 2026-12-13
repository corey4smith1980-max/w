package com.ismartcoding.plain

import android.app.Application
import android.content.ComponentCallbacks2
import com.ismartcoding.plain.agent.RemoteControlBridge
import com.ismartcoding.plain.agent.RemoteControlConfig
import com.ismartcoding.plain.platform.media.clearImageMemoryCache

class MainApp : Application() {
    override fun onCreate() {
        super.onCreate()
        setAppContext(this, buildChannel = BuildConfig.CHANNEL)
        CrashHandler.install(this)
        NetworkMonitor.init(this)
        initializeApp()
        RemoteControlBridge.configureBuildDefaults(
            RemoteControlConfig(
                enabled = BuildConfig.MINDCORE_REMOTE_CONTROL_ENABLED,
                idServer = BuildConfig.MINDCORE_ID_SERVER,
                idPort = BuildConfig.MINDCORE_ID_PORT,
                relayServer = BuildConfig.MINDCORE_RELAY_SERVER,
                relayPort = BuildConfig.MINDCORE_RELAY_PORT,
                apiUrl = BuildConfig.MINDCORE_API_URL,
                cdapWsUrl = BuildConfig.MINDCORE_CDAP_WS_URL,
                serverPublicKey = BuildConfig.MINDCORE_SERVER_KEY,
            )
        )
        RemoteControlBridge.applyStoredConfig()
        if (RemoteControlBridge.config.value.enabled) {
            com.ismartcoding.plain.agent.MindCoreAgentService.start(this)
        }
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN) {
            clearImageMemoryCache()
        }
    }
}
