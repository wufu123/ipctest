#include <QCommandLineOption>
#include <QCommandLineParser>
#include <QDebug>
#include <QGuiApplication>
#include <QHostAddress>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>

#include <memory>

#include "rda/capture/ScreenSource.h"

namespace {

QSize parseSize(const QString& text, bool* ok)
{
    const QStringList parts = text.toLower().split(QLatin1Char('x'));
    if (parts.size() != 2) {
        *ok = false;
        return {};
    }

    bool widthOk = false;
    bool heightOk = false;
    const int width = parts.at(0).toInt(&widthOk);
    const int height = parts.at(1).toInt(&heightOk);
    *ok = widthOk && heightOk && width > 0 && height > 0;
    return *ok ? QSize(width, height) : QSize();
}

quint16 parsePort(const QString& text, bool* ok)
{
    const uint value = text.toUInt(ok);
    if (!*ok || value == 0 || value > 65535) {
        *ok = false;
        return 0;
    }
    return quint16(value);
}

} // namespace

int main(int argc, char* argv[])
{
    // QGuiApplication needs a platform plugin even when no window is shown.
    const bool hasDisplay = !qEnvironmentVariableIsEmpty("DISPLAY")
        || !qEnvironmentVariableIsEmpty("WAYLAND_DISPLAY");
    if (!hasDisplay)
        qputenv("QT_QPA_PLATFORM", "offscreen");

    QGuiApplication app(argc, argv);
    QGuiApplication::setApplicationName(QStringLiteral("rda-m0"));
    QGuiApplication::setApplicationVersion(QStringLiteral("0.1.0"));

    QCommandLineParser parser;
    parser.setApplicationDescription(
        QStringLiteral("M0: synthetic framebuffer plus an empty TCP server."));
    parser.addHelpOption();
    parser.addVersionOption();

    QCommandLineOption syntheticOption(
        QStringLiteral("synthetic"),
        QStringLiteral("Use the synthetic framebuffer (the only source in M0)."));
    QCommandLineOption sizeOption(
        { QStringLiteral("z"), QStringLiteral("size") },
        QStringLiteral("Framebuffer size, e.g. 1280x720."),
        QStringLiteral("WxH"), QStringLiteral("1280x720"));
    QCommandLineOption portOption(
        { QStringLiteral("p"), QStringLiteral("port") },
        QStringLiteral("TCP listen port (default: 5900)."),
        QStringLiteral("port"), QStringLiteral("5900"));
    parser.addOption(syntheticOption);
    parser.addOption(sizeOption);
    parser.addOption(portOption);
    parser.process(app);

    bool ok = false;
    const QSize size = parseSize(parser.value(sizeOption), &ok);
    if (!ok) {
        qCritical().noquote() << "Invalid --size:" << parser.value(sizeOption);
        return 2;
    }
    const quint16 port = parsePort(parser.value(portOption), &ok);
    if (!ok) {
        qCritical().noquote() << "Invalid --port:" << parser.value(portOption);
        return 2;
    }

    std::unique_ptr<rda::ScreenSource> source = rda::createSyntheticSource(size);
    QString error;
    if (!source->start(&error)) {
        qCritical().noquote() << "Failed to start source:" << error;
        return 2;
    }

    // One immediate grab proves that offscreen painting works.
    const QImage probe = source->grab();
    if (probe.isNull()) {
        qCritical() << "Synthetic capture returned a null image";
        return 2;
    }
    qInfo() << "[capture] source:" << source->name()
            << "size:" << source->size() << "format:" << probe.format();

    // M0 accepts TCP connections but deliberately implements no RFB protocol.
    QTcpServer server;
    QObject::connect(&server, &QTcpServer::newConnection, &server, [&server] {
        while (QTcpSocket* socket = server.nextPendingConnection()) {
            qInfo() << "[tcp] client connected:" << socket->peerAddress().toString()
                    << "port:" << socket->peerPort();
            QObject::connect(socket, &QTcpSocket::disconnected,
                             socket, &QObject::deleteLater);
        }
    });

    if (!server.listen(QHostAddress::Any, port)) {
        qCritical().noquote() << "Listen failed:" << server.errorString();
        return 3;
    }
    qInfo() << "[tcp] listening on port" << server.serverPort();

    // This timer is only an M0 capture demonstration. M1 replaces it with
    // client-request-driven capture.
    QTimer captureTimer;
    QObject::connect(&captureTimer, &QTimer::timeout, &captureTimer, [&source] {
        const QImage frame = source->grab();
        qInfo() << "[capture] grabbed frame:" << frame.size()
                << "bytesPerLine:" << frame.bytesPerLine();
    });
    captureTimer.start(1000);

    qInfo() << "[m0] entering the Qt event loop";
    return app.exec();
}
