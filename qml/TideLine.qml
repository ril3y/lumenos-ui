import QtQuick
import QtQuick.Shapes

// Tide curve + marker dot + caption (matches .tide in the kit). The curve is
// drawn in the accent color; a dot marks current tide. Values are samples.
Item {
    id: tide
    implicitHeight: 96

    property string caption: "Palm Island · sample conditions"
    // marker position along the curve, 0..1
    property real markerT: 0.37

    Shape {
        id: curve
        anchors { left: parent.left; right: parent.right; top: parent.top }
        height: 48
        preferredRendererType: Shape.CurveRenderer

        ShapePath {
            strokeColor: Theme.accent
            strokeWidth: 2
            fillColor: "transparent"
            capStyle: ShapePath.RoundCap
            joinStyle: ShapePath.RoundJoin
            // sampled from the kit's tide svg (0..1 of width), y in px of the 48 band
            startX: 0;                      startY: 40
            PathCurve { x: curve.width * 0.37; y: 8  }
            PathCurve { x: curve.width * 0.76; y: 44 }
            PathCurve { x: curve.width;        y: 18 }
        }
    }

    Rectangle {
        // tide marker dot near the crest
        width: 7; height: 7; radius: 3.5
        color: Theme.accent
        x: curve.width * tide.markerT - width / 2
        y: 8 - height / 2
    }

    Text {
        anchors { left: parent.left; bottom: parent.bottom }
        text: tide.caption
        color: Theme.muted
        font.family: Theme.fontUi
        font.pixelSize: 20
        Behavior on color { ColorAnimation { duration: Theme.sceneFade } }
    }
}
