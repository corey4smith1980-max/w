package com.ismartcoding.plain.agent

enum class AgentConnectionState {
    DISCONNECTED,
    ENROLLING,
    CONNECTING,
    ONLINE,
    ERROR,
}

data class AgentUiState(
    val supported: Boolean = false,
    val connectionState: AgentConnectionState = AgentConnectionState.DISCONNECTED,
    val statusMessage: String = "",
    val deviceId: String = "",
    val serverEndpoint: String = "",
    val accessibilityEnabled: Boolean = false,
    val projectionActive: Boolean = false,
)
