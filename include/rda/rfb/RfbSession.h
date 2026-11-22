#pragma once

#include <QByteArray>
#include <QImage>
#include <QObject>
#include <QRect>
#include <QSize>

#include <functional>

#include "rda/rfb/DirtyTracker.h"
#include "rda/rfb/RfbTypes.h"

namespace rda {

class InputInjector;

// One RFB 3.8 client connection. Works over any byte-stream transport
// (QTcpSocket, QWebSocket, ...) by feeding bytes through `feed()`.
class RfbSession : public QObject {
    Q_OBJECT

public:
    using Writer = std::function<void(const QByteArray&)>;

    RfbSession(QSize framebufferSize, InputInjector* injector, Writer writer,
               int jpegQuality = 75, QObject* parent = nullptr);

    void start();
    void feed(const QByteArray& data);

    bool hasPendingRequest() const { return pending_; }
    void offerFrame(const QImage& frame);

signals:
    void closed();

private:
    enum class State {
        WaitClientVersion,
        WaitSecurityType,
        WaitClientInit,
        Running,
    };

    void process();
    bool processRunning();
    void sendSecurityTypes();
    void sendServerInit();
    void sendFrame(const QImage& frame);
    QByteArray encodeTightJpeg(const QImage& image, const QRect& rect) const;
    void parsePixelFormat(const QByteArray& data);

    qsizetype available() const { return buffer_.size() - offset_; }
    void consume(qsizetype count);
    quint8 byteAt(qsizetype index) const { return quint8(buffer_.at(offset_ + index)); }

    QByteArray buffer_;
    qsizetype offset_ = 0;
    State state_ = State::WaitClientVersion;
    QSize size_;
    InputInjector* injector_ = nullptr;
    Writer writer_;
    PixelFormat pixelFormat_;
    QString clientVersion_;
    QRect requestRect_;
    bool requestIncremental_ = false;
    bool pending_ = false;
    bool closed_ = false;
    DirtyTracker dirty_;
    bool tightEnabled_ = false;
    bool jpegEnabled_ = false;
    int jpegQuality_ = 75;
    quint64 framesSent_ = 0;
    quint64 bytesSent_ = 0;
};

} // namespace rda
