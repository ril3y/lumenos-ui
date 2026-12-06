import QtQuick

// Large, light clock. Manrope light weight, tight tracking (matches .clock).
// pixelSize is tuned for a wall-mounted mirror viewed across a room; the kit's
// inset-preview token capped at ~62px — tune on-device for viewing distance.
Text {
    id: clock
    color: Theme.ink
    font.family: Theme.fontClock
    font.weight: Font.Light
    font.pixelSize: 96
    font.letterSpacing: -0.06 * font.pixelSize
    text: Qt.formatTime(_now, "h:mm")

    property var _now: new Date()
    Timer {
        interval: 1000; running: true; repeat: true
        onTriggered: clock._now = new Date()
    }
    Behavior on color { ColorAnimation { duration: Theme.sceneFade } }
    // TODO: tabular numerals (font.features { "tnum": 1 }) on Qt >= 6.7.
}
