package com.ismartcoding.plain.agent

object MindCoreAgentConfig {
    @Volatile
    var idServer: String = ""
        private set

    @Volatile
    var idPort: Int = 0
        private set

    @Volatile
    var relayServer: String = ""
        private set

    @Volatile
    var relayPort: Int = 0
        private set

    @Volatile
    var apiUrl: String = ""
        private set

    @Volatile
    var cdapWsUrl: String = ""
        private set

    @Volatile
    var serverPublicKey: String = ""
        private set

    @Volatile
    var appVersion: String = ""
        private set

    fun configure(
        idServer: String = MindCoreAgentConfig.idServer,
        idPort: Int = MindCoreAgentConfig.idPort,
        relayServer: String = MindCoreAgentConfig.relayServer,
        relayPort: Int = MindCoreAgentConfig.relayPort,
        apiUrl: String = MindCoreAgentConfig.apiUrl,
        cdapWsUrl: String = MindCoreAgentConfig.cdapWsUrl,
        serverPublicKey: String = MindCoreAgentConfig.serverPublicKey,
        appVersion: String = MindCoreAgentConfig.appVersion,
    ) {
        if (idServer.isNotBlank()) MindCoreAgentConfig.idServer = idServer.trim()
        if (idPort > 0) MindCoreAgentConfig.idPort = idPort
        if (relayServer.isNotBlank()) MindCoreAgentConfig.relayServer = relayServer.trim()
        if (relayPort > 0) MindCoreAgentConfig.relayPort = relayPort
        if (apiUrl.isNotBlank()) MindCoreAgentConfig.apiUrl = apiUrl.trim().trimEnd('/')
        if (cdapWsUrl.isNotBlank()) MindCoreAgentConfig.cdapWsUrl = cdapWsUrl.trim()
        if (serverPublicKey.isNotBlank()) MindCoreAgentConfig.serverPublicKey = serverPublicKey.trim()
        if (appVersion.isNotBlank()) MindCoreAgentConfig.appVersion = appVersion.trim()
    }
}
