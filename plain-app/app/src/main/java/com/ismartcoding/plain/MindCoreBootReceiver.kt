package com.ismartcoding.plain

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import com.ismartcoding.plain.agent.MindCoreAgentService
import com.ismartcoding.plain.agent.RemoteControlBridge

class MindCoreBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (
            action == Intent.ACTION_BOOT_COMPLETED ||
            action == "android.intent.action.QUICKBOOT_POWERON" ||
            action == Intent.ACTION_MY_PACKAGE_REPLACED
        ) {
            RemoteControlBridge.applyStoredConfig()
            if (!RemoteControlBridge.config.value.enabled) return
            MindCoreAgentService.start(context.applicationContext)
        }
    }
}
