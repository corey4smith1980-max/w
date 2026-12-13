package com.ismartcoding.plain.ui.components

import com.ismartcoding.plain.ui.base.PFeatureBanner
import com.ismartcoding.plain.i18n.*
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import org.jetbrains.compose.resources.stringResource
import com.ismartcoding.plain.ui.resources.Res as UiRes
import com.ismartcoding.plain.ui.resources.rocket as ui_drawable_rocket

@Composable
fun PDonationBanner(
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    PFeatureBanner(
        modifier = modifier,
        tag = stringResource(Res.string.donation),
        title = stringResource(Res.string.donation_title),
        description = stringResource(Res.string.donation_desc),
        buttonText = stringResource(Res.string.buy_me_a_coffee),
        onClick = onClick,
        tagIcon = UiRes.drawable.ui_drawable_rocket,
        buttonIcon = UiRes.drawable.ui_drawable_rocket,
    )
}
