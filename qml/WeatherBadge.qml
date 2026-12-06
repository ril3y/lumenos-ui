import QtQuick

// Right-aligned weather readout (temperature + condition). Values are
// placeholders; bind to a provider later. Matches .weather in the kit.
Column {
    id: weather
    spacing: 2

    property string temperature: "72°"
    property string condition: "Clear"

    Text {
        anchors.right: parent.right
        text: weather.temperature
        color: Theme.ink
        font.family: Theme.fontUi
        font.pixelSize: 40
        Behavior on color { ColorAnimation { duration: Theme.sceneFade } }
    }
    Text {
        anchors.right: parent.right
        text: weather.condition
        color: Theme.muted
        font.family: Theme.fontUi
        font.pixelSize: 22
        Behavior on color { ColorAnimation { duration: Theme.sceneFade } }
    }
    // TODO: bind temperature/condition to a weather source + Lucide icon.
}
