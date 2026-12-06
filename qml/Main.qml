import QtQuick
import QtQuick.Window

// Root portrait display. Layering (back -> front): ambient background (art/video)
// + scrim + stars, then header (clock / weather), centered wordmark, tide line.
Window {
    id: root
    visible: true
    title: "LumenOS"

    // On-device: fullscreen portrait 1080x1920 on the Wayland panel.
    width: 1080
    height: 1920
    visibility: Window.FullScreen
    color: Theme.mirrorBase          // black base = mirror reflects where unlit

    // layout proportion from the kit (.screen padding: 7%)
    readonly property real pad: width * 0.07

    SceneBackground { anchors.fill: parent }

    // HEADER — clock (left) + weather (right)
    Item {
        id: header
        anchors {
            top: parent.top; left: parent.left; right: parent.right
            margins: root.pad
        }
        height: clock.implicitHeight

        Clock {
            id: clock
            anchors { left: parent.left; top: parent.top }
        }
        WeatherBadge {
            anchors { right: parent.right; top: parent.top }
        }
    }

    // CENTER — wordmark (hidden at night, per the design)
    Image {
        id: logo
        source: "qrc:/qt/qml/LumenOsUi/assets/logos/LumenOS-daybreak.svg"
        anchors.centerIn: parent
        width: parent.width * 0.6
        fillMode: Image.PreserveAspectFit
        smooth: true
        visible: opacity > 0
        opacity: Theme.scene === "night" ? 0 : 1
        Behavior on opacity { NumberAnimation { duration: Theme.sceneFade } }
    }

    // BOTTOM — tide line
    TideLine {
        anchors {
            bottom: parent.bottom; left: parent.left; right: parent.right
            margins: root.pad
        }
    }

    // --- input ---
    // Keyboard now; gesture events (lumenos-gesture service) wired later.
    // Swipe-left => next scene (+1), swipe-right => previous (-1).
    // See docs/lumenos-gesture-cv.md (design in progress).
    focus: true
    Keys.onRightPressed: Theme.cycle(+1)
    Keys.onLeftPressed:  Theme.cycle(-1)

    // Touch/drag fallback for bench testing (horizontal drag across the display).
    MouseArea {
        anchors.fill: parent
        property real startX: 0
        preventStealing: true
        onPressed: (m) => startX = m.x
        onReleased: (m) => {
            var dx = m.x - startX
            if (Math.abs(dx) > width * 0.12)
                Theme.cycle(dx < 0 ? +1 : -1)   // drag left = next
        }
    }
}
