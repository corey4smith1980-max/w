package com.ismartcoding.plain.agent

/**
 * ID and Relay server configuration for connecting MindCore Desk Android Agent
 * directly to MindCore Desk ID/Relay servers over WAN / network infrastructure.
 */
object MindCore DeskAgentConfig {
    @Volatile
    var idServer: String = "104.207.90.103"
        private set

    @Volatile
    var idPort: Int = 21116
        private set

    @Volatile
    var relayServer: String = "104.207.90.103"
        private set

    @Volatile
    var relayPort: Int = 21117
        private set

    @Volatile
    var apiUrl: String = "http://104.207.90.103:21121"
        private set

    @Volatile
    var cdapWsUrl: String = "ws://104.207.90.103:21122/cdap"
        private set

    @Volatile
    var serverPublicKey: String = "ddU+/IrwdxX+Y/CGwJK7Ap3/lGNvYrLMTXcizekHlWo="
        private set

    @Volatile
    var appVersion: String = "4.0.0"
        private set

    fun configure(
        idServer: String = MindCore DeskAgentConfig.idServer,
        idPort: Int = MindCore DeskAgentConfig.idPort,
        relayServer: String = MindCore DeskAgentConfig.relayServer,
        relayPort: Int = MindCore DeskAgentConfig.relayPort,
        apiUrl: String = MindCore DeskAgentConfig.apiUrl,
        cdapWsUrl: String = MindCore DeskAgentConfig.cdapWsUrl,
        serverPublicKey: String = MindCore DeskAgentConfig.serverPublicKey,
        appVersion: String = MindCore DeskAgentConfig.appVersion,
    ) {
        if (idServer.isNotBlank()) MindCore DeskAgentConfig.idServer = idServer.trim()
        if (idPort > 0) MindCore DeskAgentConfig.idPort = idPort
        if (relayServer.isNotBlank()) MindCore DeskAgentConfig.relayServer = relayServer.trim()
        if (relayPort > 0) MindCore DeskAgentConfig.relayPort = relayPort
        if (apiUrl.isNotBlank()) MindCore DeskAgentConfig.apiUrl = apiUrl.trim().trimEnd('/')
        if (cdapWsUrl.isNotBlank()) MindCore DeskAgentConfig.cdapWsUrl = cdapWsUrl.trim()
        if (serverPublicKey.isNotBlank()) MindCore DeskAgentConfig.serverPublicKey = serverPublicKey.trim()
        if (appVersion.isNotBlank()) MindCore DeskAgentConfig.appVersion = appVersion.trim()
    }
}
