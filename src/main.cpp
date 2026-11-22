#include <QCommandLineOption>
#include <QCommandLineParser>
#include <QDebug>
#include <QGuiApplication>
#include <QImage>
#include <QSize>

#include <memory>

#include "rda/capture/ScreenSource.h"
#include "rda/input/InputInjector.h"
#include "rda/input/InputState.h"
#include "rda/rfb/RfbServer.h"

namespace {

QSize parseSize(const QString& text, bool* ok)
{
    const QStringList parts = text.toLower().split(QLatin1Char('x'));
    if (parts.size() != 2) {
        *ok = false;
        return {};
    }
    const int width = parts.at(0).toInt(ok);
    if (!*ok)
        return {};
    const int height = parts.at(1).toInt(ok);
    if (!*ok)
        return {};
    if (width <= 0 || height <= 0) {
        *ok = false;
        return {};
    }
    return QSize(width, height);
}

quint16 parsePort(const QString& text, bool* ok, bool allowZero = false)
{
    const uint value = text.toUInt(ok);
    if (!*ok || value > 65535 || (!allowZero && value == 0)) {
        *ok = false;
        return 0;
    }
    return quint16(value);
}

} // namespace

int main(int argc, char* argv[])
{
    const bool hasDisplay = !qEnvironmentVariableIsEmpty("DISPLAY")
        || !qEnvironmentVariableIsEmpty("WAYLAND_DISPLAY");
    if (!hasDisplay)
        qputenv("QT_QPA_PLATFORM", "offscreen");

    QGuiApplication app(argc, argv);
    QGuiApplication::setApplicationName(QStringLiteral("rda"));
    QGuiApplication::setApplicationVersion(QStringLiteral("0.1.0"));
    QGuiApplication::setApplicationDisplayName(QStringLiteral("rda - remote desktop learning project"));

    QCommandLineParser parser;
    parser.setApplicationDescription(
        QStringLiteral("RFB 3.8 (VNC-compatible) server with TCP + WebSocket transports.\n"
                       "Milestone M2: dirty rectangles, Raw or Tight/JPEG encodings."));
    parser.addHelpOption();
    parser.addVersionOption();

    QCommandLineOption sourceOption(
        {QStringLiteral("s"), QStringLiteral("source")},
        QStringLiteral("Framebuffer source: synthetic | screen (default: screen when a display exists)"),
        QStringLiteral("source"));
    QCommandLineOption sizeOption(
        {QStringLiteral("z"), QStringLiteral("size")},
        QStringLiteral("Synthetic framebuffer size, e.g. 1280x720"),
        QStringLiteral("WxH"), QStringLiteral("1280x720"));
    QCommandLineOption portOption(
        {QStringLiteral("p"), QStringLiteral("port")},
        QStringLiteral("RFB TCP port (default: 5900)"),
        QStringLiteral("port"), QStringLiteral("5900"));
    QCommandLineOption wsPortOption(
        {QStringLiteral("w"), QStringLiteral("ws-port")},
        QStringLiteral("RFB over WebSocket port, 0 disables it (default: 6080)"),
        QStringLiteral("port"), QStringLiteral("6080"));
    QCommandLineOption fpsOption(
        {QStringLiteral("f"), QStringLiteral("fps")},
        QStringLiteral("Capture rate in frames per second (default: 30)"),
        QStringLiteral("fps"), QStringLiteral("30"));
    QCommandLineOption jpegOption(
        QStringLiteral("jpeg-quality"),
        QStringLiteral("Tight/JPEG quality for incremental updates, 10-95 (default: 75)"),
        QStringLiteral("quality"), QStringLiteral("75"));
    QCommandLineOption injectOption(
        {QStringLiteral("i"), QStringLiteral("inject")},
        QStringLiteral("Input backend: auto | x11 | log (default: auto)"),
        QStringLiteral("backend"), QStringLiteral("auto"));
    QCommandLineOption verboseOption(
        QStringLiteral("verbose"),
        QStringLiteral("Log every input event"));

    parser.addOption(sourceOption);
    parser.addOption(sizeOption);
    parser.addOption(portOption);
    parser.addOption(wsPortOption);
    parser.addOption(fpsOption);
    parser.addOption(jpegOption);
    parser.addOption(injectOption);
    parser.addOption(verboseOption);
    parser.process(app);

    QString sourceKind = parser.value(sourceOption).toLower();
    if (sourceKind.isEmpty())
        sourceKind = hasDisplay ? QStringLiteral("screen") : QStringLiteral("synthetic");
    if (sourceKind != QLatin1String("synthetic") && sourceKind != QLatin1String("screen")) {
        qCritical().noquote() << "Unknown --source:" << sourceKind;
        return 2;
    }
    if (sourceKind == QLatin1String("screen") && !hasDisplay) {
        qCritical() << "The screen source needs DISPLAY or WAYLAND_DISPLAY. "
                       "Use --source synthetic in a headless session.";
        return 2;
    }

    bool ok = true;
    const QSize syntheticSize = parseSize(parser.value(sizeOption), &ok);
    if (!ok) {
        qCritical().noquote() << "Invalid --size:" << parser.value(sizeOption);
        return 2;
    }

    const quint16 tcpPort = parsePort(parser.value(portOption), &ok);
    if (!ok) {
        qCritical().noquote() << "Invalid --port:" << parser.value(portOption);
        return 2;
    }
    const quint16 wsPort = parsePort(parser.value(wsPortOption), &ok, true);
    if (!ok) {
        qCritical().noquote() << "Invalid --ws-port:" << parser.value(wsPortOption);
        return 2;
    }
    int fps = parser.value(fpsOption).toInt(&ok);
    if (!ok || fps <= 0 || fps > 120) {
        qCritical().noquote() << "Invalid --fps:" << parser.value(fpsOption);
        return 2;
    }
    const int jpegQuality = parser.value(jpegOption).toInt(&ok);
    if (!ok || jpegQuality < 10 || jpegQuality > 95) {
        qCritical().noquote() << "Invalid --jpeg-quality:" << parser.value(jpegOption);
        return 2;
    }

    rda::InputState inputState;
    std::unique_ptr<rda::ScreenSource> source = sourceKind == QLatin1String("screen")
        ? rda::createQtScreenSource()
        : rda::createSyntheticSource(syntheticSize, &inputState);

    QString error;
    if (!source->start(&error)) {
        qCritical().noquote() << "Failed to start screen source:" << error;
        return 2;
    }

    if (sourceKind == QLatin1String("screen")) {
        const QImage probe = source->grab();
        if (probe.isNull()) {
            qCritical() << "Screen capture returned a null image. "
                           "Check the display server / permissions.";
            return 2;
        }
        qInfo() << "[capture] screen capture OK:" << probe.size() << "format" << probe.format();
    }

    const QString injectKind = parser.value(injectOption).toLower();
    const bool verbose = parser.isSet(verboseOption);
    std::unique_ptr<rda::InputInjector> injector;

    if (injectKind == QLatin1String("x11") || injectKind == QLatin1String("auto")) {
        if (hasDisplay) {
            QString injectError;
            injector = rda::createX11Injector(inputState, &injectError);
            if (!injector)
                qWarning().noquote() << "[input] X11 injection unavailable:" << injectError;
        } else if (injectKind == QLatin1String("x11")) {
            qWarning() << "[input] --inject x11 requested without a display";
        }
    }
    if (!injector) {
        injector = rda::createLoggingInjector(inputState, verbose);
        qInfo() << "[input] using logging injector";
    }

    rda::RfbServer server(source.get(), injector.get());
    server.setFps(fps);
    server.setJpegQuality(jpegQuality);
    if (!server.start(tcpPort, wsPort, &error)) {
        qCritical().noquote() << "Failed to start RFB server:" << error;
        return 3;
    }

    qInfo().noquote() << "[rda] framebuffer:" << source->size() << "source:" << source->name()
                      << "fps:" << fps << "jpeg-quality:" << jpegQuality;
    qInfo().noquote() << QStringLiteral("[rda] RFB / TCP      : vnc://127.0.0.1:%1").arg(tcpPort);
    if (wsPort > 0)
        qInfo().noquote() << QStringLiteral("[rda] RFB / WebSocket: ws://127.0.0.1:%1").arg(wsPort);
    qInfo().noquote() << QStringLiteral("[rda] Web client     : python3 -m http.server 8000 -d client-web");
    qInfo().noquote() << QStringLiteral("[rda]                  then open http://127.0.0.1:8000");
    qInfo().noquote() << QStringLiteral("[rda] Desktop viewer : vncviewer 127.0.0.1:%1").arg(tcpPort);

    return app.exec();
}
