#pragma once

#include <QObject>
#include <QSize>

class QTcpServer;
class QTimer;
class QWebSocketServer;

namespace rda {

class InputInjector;
class RfbSession;
class ScreenSource;

class RfbServer : public QObject {
    Q_OBJECT

public:
    RfbServer(ScreenSource* source, InputInjector* injector, QObject* parent = nullptr);

    void setFps(int fps);
    void setJpegQuality(int quality);
    bool start(quint16 tcpPort, quint16 wsPort, QString* error);

private slots:
    void tick();
    void onTcpConnection();
    void onWsConnection();

private:
    ScreenSource* source_ = nullptr;
    InputInjector* injector_ = nullptr;
    QSize size_;
    int fps_ = 30;
    int jpegQuality_ = 75;
    QTcpServer* tcpServer_ = nullptr;
    QWebSocketServer* wsServer_ = nullptr;
    QTimer* timer_ = nullptr;
};

} // namespace rda
