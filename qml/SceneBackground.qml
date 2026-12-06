import QtQuick

// Ambient background layer: base black (mirror), optional ambient art/video,
// a translucent top+bottom scrim for readability, and a night starfield.
// Video is wired later via QtMultimedia (GStreamer -> Hantro NV12 decode ->
// etnaviv), composited by Weston. See docs/lumenos-video-gpu.md.
Item {
    id: bg

    Rectangle { anchors.fill: parent; color: Theme.mirrorBase }

    // ambient still/clip source per scene (TODO: provide real sources + Video)
    property url artSource: ""

    Image {
        id: art
        anchors.fill: parent
        fillMode: Image.PreserveAspectCrop
        source: bg.artSource
        visible: source != "" && Theme.scene !== "night"
        smooth: true
    }

    // TODO: Video { } ambient vertical clip for Day (muted, looping) via QtMultimedia.

    // scrim: translucent top+bottom, clear middle (from .shade gradient)
    Rectangle {
        anchors.fill: parent
        visible: Theme.scene !== "night"
        gradient: Gradient {
            GradientStop { position: 0.00; color: Theme.scrim }
            GradientStop { position: 0.43; color: "transparent" }
            GradientStop { position: 1.00; color: Theme.scrim }
        }
    }

    // night: starfield instead of the scrim
    Canvas {
        id: stars
        anchors.fill: parent
        visible: Theme.scene === "night"
        onVisibleChanged: if (visible) requestPaint()
        onPaint: {
            var ctx = getContext("2d")
            ctx.reset()
            ctx.fillStyle = "#f4e5ce"
            ctx.globalAlpha = 0.6
            var pts = [[0.20,0.29],[0.44,0.23],[0.85,0.35],[0.62,0.42],
                       [0.27,0.51],[0.52,0.31],[0.36,0.39],[0.76,0.49]]
            for (var i = 0; i < pts.length; i++) {
                ctx.beginPath()
                ctx.arc(width * pts[i][0], height * pts[i][1], 1.3, 0, 2 * Math.PI)
                ctx.fill()
            }
        }
    }
}
