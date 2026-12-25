package app.homejam.ui

import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.unit.dp

/** The icons of the web app: Lucide (ISC License, https://lucide.dev), 2 px stroke; a filled one is `…Filled`. */
object Icons {
    val House by icon(
        "M15 21v-8a1 1 0 0 0-1-1h-4a1 1 0 0 0-1 1v8",
        "M3 10a2 2 0 0 1 .709-1.528l7-6a2 2 0 0 1 2.582 0l7 6A2 2 0 0 1 21 10v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z",
    )
    val Image by icon(
        "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z",
        "M7 9a2 2 0 1 0 4 0a2 2 0 1 0 -4 0z",
        "m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21",
    )
    val ImageOff by icon(
        "M2 2L22 22", "M10.41 10.41a2 2 0 1 1-2.83-2.83", "M13.5 13.5L6 21", "M18 12L21 15",
        "M3.59 3.59A2 2 0 0 0 3 5v14a2 2 0 0 0 2 2h14c.55 0 1.052-.22 1.41-.59", "M21 15V5a2 2 0 0 0-2-2H9",
    )
    val ImageUp by icon(
        "M10.3 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v10l-3.1-3.1a2 2 0 0 0-2.814.014L6 21",
        "m14 19.5 3-3 3 3", "M17 22v-5.5", "M7 9a2 2 0 1 0 4 0a2 2 0 1 0 -4 0z",
    )
    val BellRing by icon(
        "M10.268 21a2 2 0 0 0 3.464 0", "M22 8c0-2.3-.8-4.3-2-6", "M4 2C2.8 3.7 2 5.7 2 8",
        "M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326",
    )
    val Search by icon("m21 21-4.34-4.34", "M3 11a8 8 0 1 0 16 0a8 8 0 1 0 -16 0z")
    val Library by icon("m16 6 4 14", "M12 6v14", "M8 8v12", "M4 4v16")
    val Heart by icon(
        "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2" +
            " 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5",
    )
    val HeartFilled by filled(
        "M2 9.5a5.5 5.5 0 0 1 9.591-3.676.56.56 0 0 0 .818 0A5.49 5.49 0 0 1 22 9.5c0 2.29-1.5 4-3 5.5l-5.492 5.313a2" +
            " 2 0 0 1-3 .019L5 15c-1.5-1.5-3-3.2-3-5.5",
    )
    val Play by icon("M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z")
    val PlayFilled by filled("M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z")
    val Pause by icon(
        "M15 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-16a1 1 0 0 1 1 -1z",
        "M6 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-16a1 1 0 0 1 1 -1z",
    )
    val PauseFilled by filled(
        "M15 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-16a1 1 0 0 1 1 -1z",
        "M6 3h3a1 1 0 0 1 1 1v16a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-16a1 1 0 0 1 1 -1z",
    )
    val SkipForward by icon("M21 4v16", "M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z")
    val SkipForwardFilled by filled(
        "M21 4v16",
        "M6.029 4.285A2 2 0 0 0 3 6v12a2 2 0 0 0 3.029 1.715l9.997-5.998a2 2 0 0 0 .003-3.432z",
    )
    val SkipBack by icon("M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z", "M3 20V4")
    val SkipBackFilled by filled(
        "M17.971 4.285A2 2 0 0 1 21 6v12a2 2 0 0 1-3.029 1.715l-9.997-5.998a2 2 0 0 1-.003-3.432z",
        "M3 20V4",
    )
    val Shuffle by icon(
        "m18 14 4 4-4 4",
        "m18 2 4 4-4 4",
        "M2 18h1.973a4 4 0 0 0 3.3-1.7l5.454-8.6a4 4 0 0 1 3.3-1.7H22",
        "M2 6h1.972a4 4 0 0 1 3.6 2.2",
        "M22 18h-6.041a4 4 0 0 1-3.3-1.8l-.359-.45",
    )
    val Sparkle by filled(
        "M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051" +
            "a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051" +
            "a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z",
    )
    val Repeat by icon("m17 2 4 4-4 4", "M3 11v-1a4 4 0 0 1 4-4h14", "m7 22-4-4 4-4", "M21 13v1a4 4 0 0 1-4 4H3")
    val Repeat1 by icon("m17 2 4 4-4 4", "M3 11v-1a4 4 0 0 1 4-4h14", "m7 22-4-4 4-4", "M21 13v1a4 4 0 0 1-4 4H3", "M11 10h1v4")
    val ChevronDown by icon("m6 9 6 6 6-6")
    val ChevronRight by icon("m9 18 6-6-6-6")
    val ArrowLeft by icon("m12 19-7-7 7-7", "M19 12H5")
    val EllipsisVertical by icon(
        "M11 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M11 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M11 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
    )
    val ListMusic by icon("M16 5H3", "M11 12H3", "M11 19H3", "M21 16V5", "M15 16a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z")
    val ListPlus by icon("M16 5H3", "M11 12H3", "M16 19H3", "M18 9v6", "M21 12h-6")
    val ListEnd by icon("M16 5H3", "M16 12H3", "M9 19H3", "m16 16-3 3 3 3", "M21 5v12a2 2 0 0 1-2 2h-6")
    val Plus by icon("M5 12h14", "M12 5v14")
    val Check by icon("M20 6 9 17l-5-5")
    val X by icon("M18 6 6 18", "m6 6 12 12")
    val CircleArrowDown by icon("M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0z", "M12 8v8", "m8 12 4 4 4-4")
    val ArrowDownToLine by icon("M12 17V3", "m6 11 6 6 6-6", "M19 21H5")
    val Smartphone by icon("M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1 -2 2h-8a2 2 0 0 1 -2 -2v-16a2 2 0 0 1 2 -2z", "M12 18h.01")
    val Tablet by icon("M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-16a2 2 0 0 1 2 -2z", "M12 18L12.01 18")
    val Laptop by icon(
        "M18 5a2 2 0 0 1 2 2v8.526a2 2 0 0 0 .212.897l1.068 2.127a1 1 0 0 1-.9 1.45H3.62a1 1 0 0 1-.9-1.45l1.068-2.12" +
            "7A2 2 0 0 0 4 15.526V7a2 2 0 0 1 2-2z",
        "M20.054 15.987H3.946",
    )
    val Speaker by icon(
        "M6 2h12a2 2 0 0 1 2 2v16a2 2 0 0 1 -2 2h-12a2 2 0 0 1 -2 -2v-16a2 2 0 0 1 2 -2z",
        "M12 6h.01",
        "M8 14a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z",
        "M12 14h.01",
    )
    val MonitorSpeaker by icon(
        "M5.5 20H8",
        "M17 9h.01",
        "M14 4h6a2 2 0 0 1 2 2v12a2 2 0 0 1 -2 2h-6a2 2 0 0 1 -2 -2v-12a2 2 0 0 1 2 -2z",
        "M8 6H4a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h4",
        "M16 15a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
    )
    val Cast by icon(
        "M2 8V6a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-6",
        "M2 12a9 9 0 0 1 8 8",
        "M2 16a5 5 0 0 1 4 4",
        "M2 20L2.01 20",
    )
    val PartyPopper by icon(
        "M10 2.015a3 3 0 0 1 .836 3.216",
        "M14.53 8.849c0-.798.37-1.596 1.755-1.596 1.126 0 1.855-.515 1.855-1.684C18.153 2.948 20.6 2 22 2",
        "M15 2h.01",
        "M21 16h.01",
        "M22 11.764a3 3 0 0 0-4.246.247",
        "M22 7h.01",
        "M3.828 15.828 8.13 20.13",
        "m5.46 11.462 7.001 7",
        "M6 3h.01",
        "M6.591 8.465a1 1 0 0 1 1.585-.249l7.595 7.454a1 1 0 0 1-.341 1.646l-12.134 4.68A1 1 0 0 1 2 20.713L6.54 8.57" +
            "9z",
    )
    val User by icon("M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2", "M8 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z")
    val Users by icon(
        "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
        "M16 3.128a4 4 0 0 1 0 7.744",
        "M22 21v-2a4 4 0 0 0-3-3.87",
        "M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z",
    )
    val UserPlus by icon(
        "M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2",
        "M5 7a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z",
        "M19 8L19 14",
        "M22 11L16 11",
    )
    val QrCode by icon(
        "M4 3h3a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1z",
        "M17 3h3a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1z",
        "M4 16h3a1 1 0 0 1 1 1v3a1 1 0 0 1 -1 1h-3a1 1 0 0 1 -1 -1v-3a1 1 0 0 1 1 -1z",
        "M21 16h-3a2 2 0 0 0-2 2v3",
        "M21 21v.01",
        "M12 7v3a2 2 0 0 1-2 2H7",
        "M3 12h.01",
        "M12 3h.01",
        "M12 16v.01",
        "M16 12h1",
        "M21 12v.01",
        "M12 21v-1",
    )
    val Share2 by icon(
        "M15 5a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M3 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M15 19a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M8.59 13.51L15.42 17.49",
        "M15.41 6.51L8.59 10.49",
    )
    val Pencil by icon(
        "M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32" +
            "a2 2 0 0 0 .83-.497z",
        "m15 5 4 4",
    )
    val Trash2 by icon(
        "M10 11v6",
        "M14 11v6",
        "M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6",
        "M3 6h18",
        "M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2",
    )
    val Lock by icon(
        "M5 11h14a2 2 0 0 1 2 2v7a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-7a2 2 0 0 1 2 -2z",
        "M7 11V7a5 5 0 0 1 10 0v4",
    )
    val ExternalLink by icon("M15 3h6v6", "M10 14 21 3", "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6")
    val AudioLines by icon("M2 10v3", "M6 6v11", "M10 3v18", "M14 8v7", "M18 5v13", "M22 10v3")
    val Radio by icon(
        "M16.247 7.761a6 6 0 0 1 0 8.478",
        "M19.075 4.933a10 10 0 0 1 0 14.134",
        "M4.925 19.067a10 10 0 0 1 0-14.134",
        "M7.753 16.239a6 6 0 0 1 0-8.478",
        "M10 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0z",
    )
    val Disc3 by icon(
        "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0z",
        "M6 12c0-1.7.7-3.2 1.8-4.2",
        "M10 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0z",
        "M18 12c0 1.7-.7 3.2-1.8 4.2",
    )
    val Settings by icon(
        "M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1 2.33 4.033 2.34 2.34 0 0 0 " +
            "0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-" +
            "1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1." +
            "915",
        "M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
    )
    val WifiOff by icon(
        "M12 20h.01",
        "M8.5 16.429a5 5 0 0 1 7 0",
        "M5 12.859a10 10 0 0 1 5.17-2.69",
        "M19 12.859a10 10 0 0 0-2.007-1.523",
        "M2 8.82a15 15 0 0 1 4.177-2.643",
        "M22 8.82a15 15 0 0 0-11.288-3.764",
        "m2 2 20 20",
    )
    val TriangleAlert by icon(
        "m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3",
        "M12 9v4",
        "M12 17h.01",
    )
    val Clock by icon("M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0z", "M12 6v6l4 2")
    val Minus by icon("M5 12h14")
    val GripVertical by icon(
        "M8 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M8 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M8 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M14 12a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M14 5a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
        "M14 19a1 1 0 1 0 2 0a1 1 0 1 0 -2 0z",
    )
    val ArrowUpDown by icon("m21 16-4 4-4-4", "M17 20V4", "m3 8 4-4 4 4", "M7 4v16")
    val Link2 by icon("M9 17H7A5 5 0 0 1 7 7h2", "M15 7h2a5 5 0 1 1 0 10h-2", "M8 12L16 12")
    val Volume1 by icon(
        "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a" +
            "1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z",
        "M16 9a5 5 0 0 1 0 6",
    )
    val Volume2 by icon(
        "M11 4.702a.705.705 0 0 0-1.203-.498L6.413 7.587A1.4 1.4 0 0 1 5.416 8H3a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2.416a" +
            "1.4 1.4 0 0 1 .997.413l3.383 3.384A.705.705 0 0 0 11 19.298z",
        "M16 9a5 5 0 0 1 0 6",
        "M19.364 18.364a9 9 0 0 0 0-12.728",
    )
    val Music by icon(
        "M21 16V3a1 1 0 0 0-1.28-.96l-10 2.917a1 1 0 0 0-.72.96V19",
        "M15 16a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M3 19a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
    )
    val GitFork by icon(
        "M9 18a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M3 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M15 6a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
        "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9",
        "M12 12v3",
    )
    val Merge by icon("m8 6 4-4 4 4", "M12 2v10.3a4 4 0 0 1-1.172 2.872L4 22", "m20 22-5-5")
    val CircleX by icon("M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0z", "m15 9-6 6", "m9 9 6 6")
    val RotateCw by icon("M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8", "M21 3v5h-5")
    val Eye by icon(
        "M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0",
        "M9 12a3 3 0 1 0 6 0a3 3 0 1 0 -6 0z",
    )
    val EyeOff by icon(
        "M10.733 5.076a10.744 10.744 0 0 1 11.205 6.575 1 1 0 0 1 0 .696 10.8 10.8 0 0 1-1.444 2.49",
        "M14.084 14.158a3 3 0 0 1-4.242-4.242",
        "M17.479 17.499a10.75 10.75 0 0 1-15.417-5.151 1 1 0 0 1 0-.696 10.75 10.75 0 0 1 4.446-5.143",
        "m2 2 20 20",
    )
    val ListX by icon("M16 5H3", "M11 12H3", "M16 19H3", "m15.5 9.5 5 5", "m20.5 9.5-5 5")
    val Globe by icon(
        "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0z",
        "M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20",
        "M2 12h20",
    )
    val LogOut by icon("m16 17 5-5-5-5", "M21 12H9", "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4")
    val Bookmark by icon(
        "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 " +
            "0 0 1 2-2z",
    )
    val BookmarkPlus by icon(
        "M12 7v6",
        "M15 10H9",
        "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 0 0 1 2-2z",
    )
    val BookmarkFilled by filled(
        "M17 3a2 2 0 0 1 2 2v15a1 1 0 0 1-1.496.868l-4.512-2.578a2 2 0 0 0-1.984 0l-4.512 2.578A1 1 0 0 1 5 20V5a2 2 " +
            "0 0 1 2-2z",
    )
    val History by icon("M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8", "M3 3v5h5", "M12 7v5l4 2")
    val Square by icon("M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z")
    val SquareCheck by icon(
        "M5 3h14a2 2 0 0 1 2 2v14a2 2 0 0 1 -2 2h-14a2 2 0 0 1 -2 -2v-14a2 2 0 0 1 2 -2z",
        "m16 9-5.5 5.5L8 12",
    )
    val ArrowUp by icon("m5 12 7-7 7 7", "M12 19V5")
    val ArrowDown by icon("M12 5v14", "m19 12-7 7-7-7")
    val CornerDownRight by icon("m15 10 5 5-5 5", "M4 4v7a4 4 0 0 0 4 4h12")
    val CircleUserRound by icon(
        "M17.925 20.056a6 6 0 0 0-11.851.001",
        "M8 11a4 4 0 1 0 8 0a4 4 0 1 0 -8 0z",
        "M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0z",
    )

    private fun icon(vararg paths: String) = lazy(LazyThreadSafetyMode.NONE) { draw(paths, null) }

    private fun filled(vararg paths: String) = lazy(LazyThreadSafetyMode.NONE) { draw(paths, SolidColor(Color.Black)) }

    private fun draw(paths: Array<out String>, fill: SolidColor?): ImageVector = ImageVector.Builder(
        defaultWidth = 24.dp, defaultHeight = 24.dp, viewportWidth = 24f, viewportHeight = 24f,
    ).apply {
        for (path in paths) {
            addPath(
                addPathNodes(path),
                fill = fill,
                stroke = SolidColor(Color.Black),
                strokeLineWidth = 2f,
                strokeLineCap = StrokeCap.Round,
                strokeLineJoin = StrokeJoin.Round,
            )
        }
    }.build()
}
