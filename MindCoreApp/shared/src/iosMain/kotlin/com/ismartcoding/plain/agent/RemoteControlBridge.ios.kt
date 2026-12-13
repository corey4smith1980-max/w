package com.ismartcoding.plain.agent

import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow

actual object RemoteControlBridge {
    actual val supported: Boolean = false

    private val emptyConfig = MutableStateFlow(RemoteControlConfig())

    actual val config: StateFlow<RemoteControlConfig> = emptyConfig

    actual fun update(config: RemoteControlConfig): String? = "Remote control is only available on Android."

    actual fun setEnabled(enabled: Boolean): String? = "Remote control is only available on Android."

    actual fun stop() = Unit
}
