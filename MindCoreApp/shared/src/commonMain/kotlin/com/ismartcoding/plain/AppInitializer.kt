package com.ismartcoding.plain

import coil3.SingletonImageLoader
import com.ismartcoding.plain.events.AppEvents
import com.ismartcoding.plain.features.settings.Language
import com.ismartcoding.plain.platform.system.LauncherShortcuts
import com.ismartcoding.plain.lib.coIO
import com.ismartcoding.plain.platform.system.Capability
import com.ismartcoding.plain.platform.system.getDeviceCapabilities
import com.ismartcoding.plain.platform.system.initDiskLogging
import com.ismartcoding.plain.platform.system.initializePlatformApp
import com.ismartcoding.plain.platform.system.newImageLoader
import com.ismartcoding.plain.rust.RustRuntime
import com.ismartcoding.plain.ui.app.MainViewModel
import com.ismartcoding.plain.ui.settings.checkAppUpdate
import com.ismartcoding.plain.features.settings.AppUpdateDownloadStatus
import com.ismartcoding.plain.features.settings.AppUpdateDownloads
import kotlinx.coroutines.flow.first

fun initializeApp() {
    SingletonImageLoader.setSafe(::newImageLoader)
    RustRuntime.start()
    initDiskLogging()
    MainViewModel.restoreDeviceSelectionOnStartup()
    AppEvents.register()
    initializePlatformApp()
    Language.observeLocale()
    LauncherShortcuts.observeSelection()
    if (Capability.APP_UPDATES in getDeviceCapabilities()) {
        coIO {
            if (checkAppUpdate(showToast = false, automatic = true) == true) {
                AppUpdateDownloads.start()
                val completed = AppUpdateDownloads.state.first { snapshot ->
                    snapshot.status == AppUpdateDownloadStatus.COMPLETED ||
                        snapshot.status == AppUpdateDownloadStatus.FAILED
                }
                if (completed.status == AppUpdateDownloadStatus.COMPLETED &&
                    completed.filePath.isNotBlank()
                ) {
                    MainViewModel.installAppUpdate(completed.filePath)
                }
            }
        }
    }
}
