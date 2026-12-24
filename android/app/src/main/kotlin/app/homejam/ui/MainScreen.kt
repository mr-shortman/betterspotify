package app.homejam.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.AnimatedContentTransitionScope
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.animation.slideInHorizontally
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutHorizontally
import androidx.compose.animation.slideOutVertically
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavDestination
import androidx.navigation.NavDestination.Companion.hasRoute
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.toRoute
import app.homejam.Account
import app.homejam.R
import kotlinx.coroutines.delay

private enum class Tab(val route: Route, val icon: ImageVector, val label: Int) {
    HOME(Route.Home, Icons.House, R.string.tab_home),
    SEARCH(Route.Search(), Icons.Search, R.string.tab_search),
    LIBRARY(Route.Library, Icons.Library, R.string.tab_library),
}

private fun NavDestination?.isTab(tab: Tab): Boolean = this != null && when (tab) {
    Tab.HOME -> hasRoute<Route.Home>()
    Tab.SEARCH -> hasRoute<Route.Search>()
    Tab.LIBRARY -> hasRoute<Route.Library>()
}

private val NavDestination?.isRoot: Boolean get() = Tab.entries.any(::isTab)

/** Counts the taps on the tab that is open already: its page goes back to the top. */
val LocalTabTaps = staticCompositionLocalOf { 0 }

val MINI_HEIGHT = 64.dp
private val BAR_HEIGHT = 64.dp
private val GAP = 8.dp
private val WIDE = 720.dp
private val RAIL = 84.dp

@Composable
fun MainScreen(account: Account, link: String?, onLink: () -> Unit, browse: (String) -> Unit, askForNotifications: () -> Unit) {
    val nav = rememberNavController()
    val scope = rememberCoroutineScope()
    val sheet = remember { PlayerSheet(scope) }
    val ui = remember(nav) {
        Ui(sheet, { route -> nav.navigate(route) { launchSingleTop = true } }, { nav.popBackStack() }, browse, askForNotifications)
    }
    var taps by remember { mutableIntStateOf(0) }
    val entry by nav.currentBackStackEntryAsState()
    var tab by remember { mutableStateOf(Tab.HOME) }
    LaunchedEffect(entry) { Tab.entries.firstOrNull { entry?.destination.isTab(it) }?.let { tab = it } }
    fun choose(next: Tab) {
        ui.player.collapse()
        if (next != tab) {
            // What was open there comes back, which need not be the page of the tab itself.
            tab = next
            nav.navigate(next.route) {
                popUpTo(nav.graph.findStartDestination().id) { saveState = true }
                launchSingleTop = true
                restoreState = true
            }
        } else if (entry?.destination.isTab(next)) {
            taps += 1
        } else {
            when (next) {
                Tab.HOME -> nav.popBackStack<Route.Home>(inclusive = false)
                Tab.SEARCH -> nav.popBackStack<Route.Search>(inclusive = false)
                Tab.LIBRARY -> nav.popBackStack<Route.Library>(inclusive = false)
            }
        }
    }
    LaunchedEffect(link) {
        if (link == null) return@LaunchedEffect
        ui.panel = null
        ui.player.collapse()
        tab = Tab.SEARCH
        nav.navigate(Route.Search(link)) { popUpTo(nav.graph.findStartDestination().id) { saveState = true } }
        onLink()
    }

    CompositionLocalProvider(LocalAccount provides account, LocalUi provides ui, LocalTabTaps provides taps) {
        val bars = WindowInsets.navigationBars.asPaddingValues()
        val status = WindowInsets.statusBars.asPaddingValues().calculateTopPadding()
        BoxWithConstraints(Modifier.fillMaxSize().ground(Role.CANVAS)) {
            val wide = maxWidth >= WIDE
            val side = WindowInsets.displayCutout.union(WindowInsets.navigationBars).only(WindowInsetsSides.Horizontal)
            val hasMini = account.player.current != null
            val bar = if (wide) 0.dp else BAR_HEIGHT + GAP
            val below = bars.calculateBottomPadding() + GAP + bar
            val covered = below + if (hasMini) MINI_HEIGHT + GAP else 0.dp
            CompositionLocalProvider(LocalInsets provides Insets(status, covered + GAP)) {
                Row(Modifier.fillMaxSize().windowInsetsPadding(side)) {
                    if (wide) Rail(tab, ::choose, Modifier.padding(top = status))
                    Box(Modifier.weight(1f).fillMaxHeight()) { Pages(nav) }
                }
            }
            // The pages end softly below what floats.
            val colors = LocalColors.current
            Spacer(Modifier.align(Alignment.BottomCenter).fillMaxWidth().height(covered + 24.dp).drawBehind {
                val canvas = colors[Role.CANVAS]
                drawRect(Brush.verticalGradient(0f to canvas.copy(alpha = 0f), 0.35f to canvas.copy(alpha = 0.92f), 1f to canvas))
            })
            val start = if (wide) RAIL else 0.dp
            if (!wide) {
                TabBar(
                    tab, ::choose,
                    // Leaves while the player grows.
                    Modifier.align(Alignment.BottomCenter).padding(bottom = bars.calculateBottomPadding() + GAP).windowInsetsPadding(side)
                        .graphicsLayer { translationY = ui.player.open * (BAR_HEIGHT * 2).toPx() },
                )
            }
            if (hasMini) PlayerOverlay(ui.player, below, start, Modifier.fillMaxSize())
            Toasts(account, Modifier.align(Alignment.BottomCenter).padding(bottom = covered + GAP).imePadding())
        }
        Dialogs()
    }
}

@Composable
private fun TabBar(tab: Tab, choose: (Tab) -> Unit, modifier: Modifier) = Row(
    modifier.padding(horizontal = 12.dp).widthIn(max = 480.dp).fillMaxWidth().height(BAR_HEIGHT)
        .shadow(12.dp, Shapes.round).ground(Role.SURFACE, Shapes.round).padding(6.dp),
    Arrangement.spacedBy(4.dp),
) { for (item in Tab.entries) TabItem(item, item == tab, { choose(item) }, Modifier.weight(1f).fillMaxHeight()) }

@Composable
private fun Rail(tab: Tab, choose: (Tab) -> Unit, modifier: Modifier) =
    Column(modifier.width(RAIL).fillMaxHeight().padding(8.dp), Arrangement.spacedBy(8.dp, Alignment.CenterVertically)) {
        for (item in Tab.entries) TabItem(item, item == tab, { choose(item) }, Modifier.fillMaxWidth().height(60.dp))
    }

@Composable
private fun TabItem(item: Tab, chosen: Boolean, choose: () -> Unit, modifier: Modifier) {
    val haptics = LocalHapticFeedback.current
    val shaped = modifier.clip(Shapes.round)
    Column(
        (if (chosen) shaped.ground(Role.HOVER, Shapes.round) else shaped).tap {
            haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
            choose()
        }.semantics { this[androidx.compose.ui.semantics.SemanticsProperties.Selected] = chosen },
        Arrangement.spacedBy(2.dp, Alignment.CenterVertically),
        Alignment.CenterHorizontally,
    ) {
        val role = if (chosen) Role.ACCENT else Role.MUTED
        Glyph(item.icon, role)
        Label(text(item.label), style = Type.small, role = if (chosen) Role.TEXT else Role.MUTED, lines = 1)
    }
}

// --- pages ----------------------------------------------------------------------------------------------------

private typealias Moves = AnimatedContentTransitionScope<NavBackStackEntry>

/** Tabs lie next to each other and fade; pages lie on top of each other and slide. */
private val Moves.betweenTabs: Boolean get() = initialState.destination.isRoot && targetState.destination.isRoot

private val quick = tween<Float>(160)

private fun Moves.enter(): EnterTransition =
    if (betweenTabs) fadeIn(quick) else slideInHorizontally(tween(280)) { it / 5 } + fadeIn(tween(200))

private fun Moves.exit(): ExitTransition =
    if (betweenTabs) fadeOut(quick) else slideOutHorizontally(tween(280)) { -it / 8 } + fadeOut(tween(200))

private fun Moves.popEnter(): EnterTransition =
    if (betweenTabs) fadeIn(quick) else slideInHorizontally(tween(280)) { -it / 8 } + fadeIn(tween(240))

/** Also follows the finger during the back gesture of the system. */
private fun Moves.popExit(): ExitTransition =
    if (betweenTabs) fadeOut(quick) else scaleOut(tween(280), 0.9f) + slideOutHorizontally(tween(280)) { it / 5 } + fadeOut(tween(240))

@Composable
private fun Pages(nav: NavHostController) = NavHost(
    nav, Route.Home, Modifier.fillMaxSize(),
    enterTransition = { enter() }, exitTransition = { exit() }, popEnterTransition = { popEnter() }, popExitTransition = { popExit() },
) {
    composable<Route.Home> { HomePage() }
    composable<Route.Library> { LibraryPage() }
    composable<Route.Search> { SearchPage(it.toRoute<Route.Search>().text) }
    composable<Route.Liked> { LikedPage() }
    composable<Route.Playlist> { PlaylistPage(it.toRoute<Route.Playlist>().id) }
    composable<Route.Album> { AlbumPage(it.toRoute<Route.Album>().id) }
    composable<Route.Artist> { ArtistPage(it.toRoute<Route.Artist>().id) }
    composable<Route.Similar> { SimilarPage(it.toRoute<Route.Similar>().id) }
    composable<Route.Radio> { RadioPage(it.toRoute<Route.Radio>().id) }
    composable<Route.MusicAlbum> { MusicAlbumPage(it.toRoute<Route.MusicAlbum>().id) }
    composable<Route.MusicArtist> { MusicArtistPage(it.toRoute<Route.MusicArtist>().id) }
    composable<Route.Imports> { ImportsPage() }
    composable<Route.Import> { ImportPage(it.toRoute<Route.Import>().id) }
    composable<Route.Settings> { SettingsPage() }
}

// --- messages -------------------------------------------------------------------------------------------------

@Composable
fun Toasts(account: Account, modifier: Modifier = Modifier) = AnimatedContent(
    account.toast, modifier.padding(horizontal = 16.dp),
    transitionSpec = {
        (slideInVertically { it } + fadeIn() + scaleIn(initialScale = 0.9f)) togetherWith (slideOutVertically { it / 2 } + fadeOut())
    },
    contentAlignment = Alignment.BottomCenter, label = "toast",
) { toast ->
    if (toast == null) return@AnimatedContent
    LaunchedEffect(toast) {
        delay(if (toast.action == null) 3500 else 6000)
        if (account.toast === toast) account.toast = null
    }
    Row(
        Modifier.shadow(10.dp, Shapes.large).ground(Role.TEXT, Shapes.large).clip(Shapes.large).tap { account.toast = null }
            .semantics { liveRegion = LiveRegionMode.Polite }.padding(horizontal = 18.dp, vertical = 12.dp),
        Arrangement.spacedBy(16.dp),
        Alignment.CenterVertically,
    ) {
        Label(toast.text, Modifier.weight(1f, fill = false), Type.second, Role.CANVAS)
        toast.action?.let { action ->
            Label(
                text(action.label),
                Modifier.clip(Shapes.round).tap {
                    account.toast = null
                    action.run()
                }.padding(horizontal = 6.dp, vertical = 4.dp),
                Type.second.copy(fontWeight = androidx.compose.ui.text.font.FontWeight.Bold), Role.CANVAS,
            )
        }
    }
}
