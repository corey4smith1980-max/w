package com.ismartcoding.plain.agent

import kotlin.test.Test
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull

class RemoteControlConfigTest {
    @Test
    fun defaultsToDisabledWithoutServerConfiguration() {
        val config = RemoteControlConfig()

        assertFalse(config.enabled)
        assertNotNull(config.validationError())
    }

    @Test
    fun acceptsCompleteUserConfiguredServer() {
        val config = RemoteControlConfig(
            idServer = "relay.example.com",
            idPort = 21116,
            relayServer = "relay.example.com",
            relayPort = 21117,
            apiUrl = "https://relay.example.com/api",
            cdapWsUrl = "wss://relay.example.com/cdap",
            serverPublicKey = "public-key",
        )

        assertNull(config.validationError())
    }
}
