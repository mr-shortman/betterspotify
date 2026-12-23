package app.betterspotify.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.platform.LocalResources
import androidx.compose.ui.unit.dp
import app.betterspotify.R
import app.betterspotify.net.Job

private val TOP_BAR = 52.dp

/** A page that was opened from another one: a list below a bar with the way back. The title appears once its head is gone. */
@Composable
fun ListPage(
    title: String,
    list: LazyListState = rememberLazyListState(),
    actions: @Composable RowScope.() -> Unit = {},
    /** The title is in the bar from the start, because the page has no head. */
    plain: Boolean = false,
    content: LazyListScope.() -> Unit,
) {
    val insets = LocalInsets.current
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(top = insets.top + TOP_BAR, bottom = insets.bottom), content = content)
        val scrolled by remember(list) { derivedStateOf { list.firstVisibleItemIndex > 0 || list.firstVisibleItemScrollOffset > 160 } }
        BackBar(title, plain || scrolled, plain || scrolled, actions)
    }
}

@Composable
private fun BackBar(title: String, solid: Boolean, titled: Boolean, actions: @Composable RowScope.() -> Unit) {
    val ui = LocalUi.current
    val colors = LocalColors.current
    val back = androidx.compose.animation.core.animateFloatAsState(if (solid) 1f else 0f, label = "bar")
    val top = LocalInsets.current.top
    Row(
        Modifier.fillMaxWidth().drawBehind { drawRect(colors[Role.CANVAS], alpha = back.value) }
            .padding(top = top).height(TOP_BAR).padding(horizontal = 6.dp),
        Arrangement.spacedBy(4.dp),
        Alignment.CenterVertically,
    ) {
        IconButton(Icons.ArrowLeft, text(R.string.back), ui.back)
        Label(title, Modifier.weight(1f).alpha(if (titled) 1f else 0f), Type.title.copy(fontSize = Type.section.fontSize * 0.9f), lines = 1)
        actions()
    }
}

/** A page of the tab bar: a big title, and next to it the ways to the imports and the settings. */
@Composable
fun TabPage(title: String, list: LazyListState = rememberLazyListState(), content: LazyListScope.() -> Unit) {
    val insets = LocalInsets.current
    ScrollToTop(list)
    Box(Modifier.fillMaxSize()) {
        LazyColumn(Modifier.fillMaxSize(), list, PaddingValues(top = insets.top, bottom = insets.bottom)) {
            item("title") { TabTitle(title) }
            content()
        }
        StatusShade()
    }
}

/** Text of the list must not run into the clock. */
@Composable
fun StatusShade() {
    Box(Modifier.fillMaxWidth().height(LocalInsets.current.top).ground(Role.CANVAS, alpha = 0.9f))
}

@Composable
fun ScrollToTop(list: LazyListState) {
    val taps = LocalTabTaps.current
    val first = remember { taps }
    LaunchedEffect(taps) { if (taps != first) list.animateScrollToItem(0) }
}

@Composable
fun TabTitle(title: String) {
    val account = LocalAccount.current
    val ui = LocalUi.current
    Row(Modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Heading(title, Modifier.weight(1f), Type.page, lines = 1)
        if (account.connectivity.offlineMode) IconButton(Icons.WifiOff, text(R.string.offline_mode_on), { ui.open(Route.Settings) }, role = Role.ACCENT)
        val jobs = rememberAnswer<List<Job>>("/api/import/jobs", "jobs").value.orEmpty()
        val loading = jobs.sumOf(Job::loading)
        val trouble = jobs.any { it.unresolved > 0 }
        Box(contentAlignment = Alignment.TopEnd) {
            val label = if (loading > 0) text(R.string.imports_loading, loading) else text(R.string.imports)
            IconButton(Icons.ArrowDownToLine, label, { ui.open(Route.Imports) })
            if (loading > 0) {
                Label("$loading", Modifier.ground(Role.ACCENT, Shapes.round).padding(horizontal = 6.dp, vertical = 1.dp), Type.small.tabular, Role.ON_ACCENT)
            } else if (trouble) {
                Box(Modifier.padding(8.dp).ground(Role.DANGER, Shapes.round).padding(4.dp))
            }
        }
        IconButton(Icons.CircleUserRound, text(R.string.settings), { ui.open(Route.Settings) }, glyph = 25.dp)
    }
}

/** Title of a part of a page. */
@Composable
fun PartTitle(title: String, modifier: Modifier = Modifier, action: @Composable () -> Unit = {}) = Row(
    modifier.fillMaxWidth().padding(start = 16.dp, end = 8.dp, top = 22.dp, bottom = 8.dp),
    verticalAlignment = Alignment.CenterVertically,
) {
    Heading(title, Modifier.weight(1f), lines = 1)
    action()
}

@Composable
fun kindName(kind: String): String = when (kind) {
    "single" -> text(R.string.single)
    "ep" -> "EP"
    else -> LocalResources.current.getString(R.string.album)
}
