package com.ismartcoding.plain.agent

import kotlinx.coroutines.flow.StateFlow

data class RemoteControlConfig(
    val enabled: Boolean = false,
    val idServer: String = "",
    val idPort: Int = 0,
    val relayServer: String = "",
    val relayPort: Int = 0,
    val apiUrl: String = "",
    val cdapWsUrl: String = "",
    val serverPublicKey: String = "",
)

fun RemoteControlConfig.validationError(): String? {
    if (idServer.isBlank()) return "ID server is required."
    if (idPort !in 1..65535) return "ID server port must be between 1 and 65535."
    if (relayServer.isBlank()) return "Relay server is required."
    if (relayPort !in 1..65535) return "Relay server port must be between 1 and 65535."
    if (!apiUrl.startsWith("http://") && !apiUrl.startsWith("https://")) {
        return "API URL must start with http:// or https://."
    }
    if (!cdapWsUrl.startsWith("ws://") && !cdapWsUrl.startsWith("wss://")) {
        return "CDAP WebSocket URL must start with ws:// or wss://."
    }
    if (serverPublicKey.isBlank()) return "Server public key is required."
    return null
}

expect object RemoteControlBridge {
    val supported: Boolean

    val config: StateFlow<RemoteControlConfig>

    fun update(config: RemoteControlConfig): String?

    fun setEnabled(enabled: Boolean): String?

    fun stop()
}
