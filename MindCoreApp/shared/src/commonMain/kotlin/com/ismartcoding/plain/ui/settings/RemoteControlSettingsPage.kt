package com.ismartcoding.plain.ui.settings

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.navigation.NavHostController
import com.ismartcoding.plain.agent.RemoteControlBridge
import com.ismartcoding.plain.i18n.Res
import com.ismartcoding.plain.i18n.remote_control
import com.ismartcoding.plain.i18n.remote_control_api_url
import com.ismartcoding.plain.i18n.remote_control_cdap_url
import com.ismartcoding.plain.i18n.remote_control_enabled
import com.ismartcoding.plain.i18n.remote_control_enabled_desc
import com.ismartcoding.plain.i18n.remote_control_id_port
import com.ismartcoding.plain.i18n.remote_control_id_server
import com.ismartcoding.plain.i18n.remote_control_public_key
import com.ismartcoding.plain.i18n.remote_control_relay_port
import com.ismartcoding.plain.i18n.remote_control_relay_server
import com.ismartcoding.plain.i18n.remote_control_save
import com.ismartcoding.plain.i18n.remote_control_saved
import com.ismartcoding.plain.i18n.remote_control_server_settings
import com.ismartcoding.plain.i18n.remote_control_warning
import com.ismartcoding.plain.ui.base.PAlert
import com.ismartcoding.plain.ui.base.PFilledButton
import com.ismartcoding.plain.ui.base.PListItem
import com.ismartcoding.plain.ui.base.PScaffold
import com.ismartcoding.plain.ui.base.PTextField
import com.ismartcoding.plain.ui.base.PTopAppBar
import com.ismartcoding.plain.ui.components.AlertType
import com.ismartcoding.plain.ui.components.DialogHelper
import com.ismartcoding.plain.ui.components.PSwitch
import com.ismartcoding.plain.ui.media.extensions.collectAsStateValue
import com.ismartcoding.plain.ui.theme.PlainTheme
import kotlinx.coroutines.launch
import org.jetbrains.compose.resources.stringResource

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RemoteControlSettingsPage(navController: NavHostController) {
    val saved = RemoteControlBridge.config.collectAsStateValue()
    var draft by remember(saved) { mutableStateOf(saved) }
    var error by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()

    fun save(enabled: Boolean = draft.enabled): String? {
        val config = draft.copy(enabled = enabled)
        val updateError = RemoteControlBridge.update(config)
        if (updateError != null) {
            error = updateError
            return updateError
        }
        draft = config
        error = ""
        return null
    }

    PScaffold(
        topBar = {
            PTopAppBar(
                onNavigateBack = { navController.navigateUp() },
                title = stringResource(Res.string.remote_control),
            )
        },
        content = { paddingValues ->
            Column(
                modifier = Modifier
                    .padding(paddingValues)
                    .verticalScroll(rememberScrollState())
                    .padding(PlainTheme.PAGE_HORIZONTAL_MARGIN),
                verticalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                PAlert(
                    description = stringResource(Res.string.remote_control_warning),
                    type = AlertType.WARNING,
                )
                PListItem(
                    title = stringResource(Res.string.remote_control_enabled),
                    subtitle = stringResource(Res.string.remote_control_enabled_desc),
                ) {
                    PSwitch(
                        checked = draft.enabled,
                        onCheckedChange = { enabled ->
                            if (!enabled) {
                                RemoteControlBridge.setEnabled(false)
                                draft = draft.copy(enabled = false)
                                error = ""
                                return@PSwitch
                            }
                            if (save(enabled = false) != null) return@PSwitch
                            val enableError = RemoteControlBridge.setEnabled(true)
                            if (enableError != null) {
                                draft = draft.copy(enabled = false)
                                error = enableError
                            }
                        },
                    )
                }
                Text(stringResource(Res.string.remote_control_server_settings))
                PTextField(
                    readOnly = false,
                    value = draft.idServer,
                    label = stringResource(Res.string.remote_control_id_server),
                    onValueChange = { draft = draft.copy(idServer = it) },
                )
                PTextField(
                    readOnly = false,
                    value = draft.idPort.takeIf { it > 0 }?.toString().orEmpty(),
                    label = stringResource(Res.string.remote_control_id_port),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    onValueChange = { draft = draft.copy(idPort = it.toIntOrNull() ?: 0) },
                )
                PTextField(
                    readOnly = false,
                    value = draft.relayServer,
                    label = stringResource(Res.string.remote_control_relay_server),
                    onValueChange = { draft = draft.copy(relayServer = it) },
                )
                PTextField(
                    readOnly = false,
                    value = draft.relayPort.takeIf { it > 0 }?.toString().orEmpty(),
                    label = stringResource(Res.string.remote_control_relay_port),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number),
                    onValueChange = { draft = draft.copy(relayPort = it.toIntOrNull() ?: 0) },
                )
                PTextField(
                    readOnly = false,
                    value = draft.apiUrl,
                    label = stringResource(Res.string.remote_control_api_url),
                    onValueChange = { draft = draft.copy(apiUrl = it) },
                )
                PTextField(
                    readOnly = false,
                    value = draft.cdapWsUrl,
                    label = stringResource(Res.string.remote_control_cdap_url),
                    onValueChange = { draft = draft.copy(cdapWsUrl = it) },
                )
                PTextField(
                    readOnly = false,
                    value = draft.serverPublicKey,
                    label = stringResource(Res.string.remote_control_public_key),
                    onValueChange = { draft = draft.copy(serverPublicKey = it) },
                )
                if (error.isNotBlank()) {
                    PAlert(description = error, type = AlertType.ERROR)
                }
                PFilledButton(
                    text = stringResource(Res.string.remote_control_save),
                    onClick = {
                        scope.launch {
                            if (save() == null) {
                                DialogHelper.showMessage(Res.string.remote_control_saved)
                            }
                        }
                    },
                )
            }
        },
    )
}
