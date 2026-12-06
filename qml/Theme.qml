pragma Singleton
import QtQuick

// Design tokens + scene state. Values map 1:1 from design/design-kit/theme.css.
// Day uses cool sea glass + white; Sunset warms the accent to sand; Night uses
// black-blue glass, muted text and a restrained amber tide line.
QtObject {
    id: theme

    // "day" | "sunset" | "night"
    property string scene: "day"
    readonly property int sceneFade: 650   // ms (matches --scene-fade)

    // --- palette (resolved from scene) ---
    readonly property color ink:    scene === "night" ? "#ede8dd" : "#ffffff"
    readonly property color muted:  scene === "night" ? "#b5b9c3" : "#dae6e9"
    readonly property color glass:  scene === "sunset" ? "#261711"
                                   : scene === "night"  ? "#080e18"
                                   : "#082737"
    readonly property color accent: scene === "sunset" ? "#ffe0ac"
                                   : scene === "night"  ? "#ebbd87"
                                   : "#c1f3e2"
    // scrim (translucent readability wash over bright video/sky)
    readonly property real scrimAlpha: scene === "sunset" ? 0.72
                                      : scene === "night"  ? 0.85
                                      : 0.67
    readonly property color scrim: scene === "sunset" ? Qt.rgba(32/255, 18/255, 12/255, scrimAlpha)
                                  : scene === "night"  ? Qt.rgba(7/255, 12/255, 22/255, scrimAlpha)
                                  : Qt.rgba(4/255, 19/255, 29/255, scrimAlpha)

    // On the real two-way mirror the base is BLACK: black = reflective glass,
    // lit pixels = floating UI. (The web mockup fills with --glass because a
    // browser has no mirror behind it; on-device we keep the base black.)
    readonly property color mirrorBase: "#000000"

    // --- typography ---
    readonly property string fontUi: "Instrument Sans"
    readonly property string fontClock: "Manrope"

    // cycle scenes (+1 = next / swipe-left; -1 = previous / swipe-right)
    function cycle(dir) {
        var order = ["day", "sunset", "night"]
        var i = order.indexOf(scene)
        var n = order.length
        scene = order[((i + (dir >= 0 ? 1 : -1)) % n + n) % n]
    }
}
