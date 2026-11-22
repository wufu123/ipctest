#include "rda/rfb/RfbServer.h"

#include "rda/capture/ScreenSource.h"
#include "rda/input/InputInjector.h"
#include "rda/rfb/RfbSession.h"

#include <QDebug>
#include <QHostAddress>
#include <QImage>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTimer>
#include <QWebSocket>
#include <QWebSocketServer>

#include <algorithm>

namespace rda {

RfbServer::RfbServer(ScreenSource* source, InputInjector* injector, QObject* parent)
    : QObject(parent)
    , source_(source)
    , injector_(injector)
    , size_(source ? source->size() : QSize())
{
}

void RfbServer::setFps(int fps)
{
    fps_ = std::clamp(fps, 1, 120);
}

void RfbServer::setJpegQuality(int quality)
{
    jpegQuality_ = std::clamp(quality, 10, 95);
}

bool RfbServer::start(quint16 tcpPort, quint16 wsPort, QString* error)
{
    tcpServer_ = new QTcpServer(this);
    if (!tcpServer_->listen(QHostAddress::Any, tcpPort)) {
        if (error)
            *error = tcpServer_->errorString();
        return false;
    }
    connect(tcpServer_, &QTcpServer::newConnection, this, &RfbServer::onTcpConnection);

    if (wsPort > 0) {
        wsServer_ = new QWebSocketServer(QStringLiteral("rda"), QWebSocketServer::NonSecureMode,
                                         this);
        if (!wsServer_->listen(QHostAddress::Any, wsPort)) {
            if (error)
                *error = wsServer_->errorString();
            return false;
        }
        connect(wsServer_, &QWebSocketServer::newConnection, this, &RfbServer::onWsConnection);
    }

    timer_ = new QTimer(this);
    connect(timer_, &QTimer::timeout, this, &RfbServer::tick);
    timer_->start(std::max(1, 1000 / fps_));
    return true;
}

void RfbServer::tick()
{
    const auto sessions = findChildren<RfbSession*>();
    const bool needed = std::any_of(sessions.begin(), sessions.end(),
                                    [](RfbSession* session) { return session->hasPendingRequest(); });
    if (!needed)
        return;

    const QImage frame = source_->grab();
    if (frame.isNull())
        return;

    for (RfbSession* session : sessions) {
        if (session->hasPendingRequest())
            session->offerFrame(frame);
    }
}

void RfbServer::onTcpConnection()
{
    while (tcpServer_->hasPendingConnections()) {
        QTcpSocket* socket = tcpServer_->nextPendingConnection();
        QPointer<QTcpSocket> guard(socket);

        auto* session = new RfbSession(
            size_, injector_,
            [guard](const QByteArray& bytes) {
                if (guard)
                    guard->write(bytes);
            },
            jpegQuality_, this);

        connect(socket, &QTcpSocket::readyRead, session,
                [socket, session]() { session->feed(socket->readAll()); });
        connect(socket, &QTcpSocket::disconnected, session, &QObject::deleteLater);
        connect(socket, &QTcpSocket::disconnected, socket, &QObject::deleteLater);
        connect(session, &RfbSession::closed, socket, &QTcpSocket::disconnectFromHost);
        connect(session, &RfbSession::closed, session, &QObject::deleteLater);

        qInfo().noquote() << "[rfb] TCP client connected:" << socket->peerAddress().toString()
                          << ":" << socket->peerPort();
        session->start();
    }
}

void RfbServer::onWsConnection()
{
    while (wsServer_->hasPendingConnections()) {
        QWebSocket* socket = wsServer_->nextPendingConnection();
        QPointer<QWebSocket> guard(socket);

        auto* session = new RfbSession(
            size_, injector_,
            [guard](const QByteArray& bytes) {
                if (guard)
                    guard->sendBinaryMessage(bytes);
            },
            jpegQuality_, this);

        connect(socket, &QWebSocket::binaryMessageReceived, session,
                [session](const QByteArray& bytes) { session->feed(bytes); });
        connect(socket, &QWebSocket::disconnected, session, &QObject::deleteLater);
        connect(socket, &QWebSocket::disconnected, socket, &QObject::deleteLater);
        connect(session, &RfbSession::closed, socket, [socket]() { socket->close(); });
        connect(session, &RfbSession::closed, session, &QObject::deleteLater);

        qInfo().noquote() << "[rfb] WebSocket client connected:" << socket->peerAddress().toString()
                          << ":" << socket->peerPort();
        session->start();
    }
}

} // namespace rda
