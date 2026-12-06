// LumenOS UI — on-mirror display ("the face").
// Native Qt Quick/QML client that renders on the Weston GL compositor through
// the Mirror's etnaviv GLES2 stack. Portrait 1080x1920. Mostly-transparent:
// black pixels read as mirror glass, luminous widgets float in the reflection.

#include <QGuiApplication>
#include <QQmlApplicationEngine>
#include <QSurfaceFormat>

int main(int argc, char *argv[])
{
    QGuiApplication app(argc, argv);
    app.setApplicationName("lumenos-ui");
    app.setOrganizationName("LumenOS");

    // Request an alpha channel so transparent/black regions let the two-way
    // mirror show through. The compositor must honor surface alpha (Weston GL does).
    QSurfaceFormat fmt = QSurfaceFormat::defaultFormat();
    fmt.setAlphaBufferSize(8);
    QSurfaceFormat::setDefaultFormat(fmt);

    QQmlApplicationEngine engine;
    QObject::connect(
        &engine, &QQmlApplicationEngine::objectCreationFailed,
        &app, [] { QCoreApplication::exit(-1); }, Qt::QueuedConnection);

    engine.loadFromModule("LumenOsUi", "Main");

    return app.exec();
}
