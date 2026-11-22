#include "rda/rfb/RfbSession.h"

#include "rda/input/InputInjector.h"

#include <QBuffer>
#include <QDebug>

#include <algorithm>
#include <cstring>

namespace rda {

namespace {

QByteArray encodePixels(const QImage& image, const QRect& rect, const PixelFormat& pf)
{
    const int bytesPerPixel = (pf.bitsPerPixel + 7) / 8;
    QByteArray out;
    out.resize(qsizetype(rect.width()) * rect.height() * bytesPerPixel);

    char* dst = out.data();
    const bool fast32 = pf.bitsPerPixel == 32 && pf.trueColor
        && pf.redMax == 255 && pf.greenMax == 255 && pf.blueMax == 255
        && pf.redShift == 16 && pf.greenShift == 8 && pf.blueShift == 0
        && pf.bigEndian == 0;

    for (int y = 0; y < rect.height(); ++y) {
        const QRgb* line = reinterpret_cast<const QRgb*>(image.constScanLine(rect.y() + y)) + rect.x();
        for (int x = 0; x < rect.width(); ++x) {
            const QRgb pixel = line[x];
            if (fast32) {
                const quint32 value = quint32(pixel) & 0x00ffffffu;
                std::memcpy(dst, &value, 4);
                dst += 4;
                continue;
            }

            const int r = (pixel >> 16) & 0xff;
            const int g = (pixel >> 8) & 0xff;
            const int b = pixel & 0xff;
            const quint32 rv = pf.redMax ? (quint32(r) * pf.redMax + 127) / 255 : 0;
            const quint32 gv = pf.greenMax ? (quint32(g) * pf.greenMax + 127) / 255 : 0;
            const quint32 bv = pf.blueMax ? (quint32(b) * pf.blueMax + 127) / 255 : 0;
            const quint32 value = (rv << pf.redShift) | (gv << pf.greenShift) | (bv << pf.blueShift);

            if (bytesPerPixel == 4) {
                if (pf.bigEndian) {
                    dst[0] = char((value >> 24) & 0xff);
                    dst[1] = char((value >> 16) & 0xff);
                    dst[2] = char((value >> 8) & 0xff);
                    dst[3] = char(value & 0xff);
                } else {
                    dst[0] = char(value & 0xff);
                    dst[1] = char((value >> 8) & 0xff);
                    dst[2] = char((value >> 16) & 0xff);
                    dst[3] = char((value >> 24) & 0xff);
                }
            } else if (bytesPerPixel == 3) {
                const quint32 v = value & 0x00ffffffu;
                if (pf.bigEndian) {
                    dst[0] = char((v >> 16) & 0xff);
                    dst[1] = char((v >> 8) & 0xff);
                    dst[2] = char(v & 0xff);
                } else {
                    dst[0] = char(v & 0xff);
                    dst[1] = char((v >> 8) & 0xff);
                    dst[2] = char((v >> 16) & 0xff);
                }
            } else if (bytesPerPixel == 2) {
                const quint16 v = quint16(value);
                if (pf.bigEndian) {
                    dst[0] = char((v >> 8) & 0xff);
                    dst[1] = char(v & 0xff);
                } else {
                    dst[0] = char(v & 0xff);
                    dst[1] = char((v >> 8) & 0xff);
                }
            } else {
                dst[0] = char(value & 0xff);
            }
            dst += bytesPerPixel;
        }
    }
    return out;
}

} // namespace

RfbSession::RfbSession(QSize framebufferSize, InputInjector* injector, Writer writer,
                       int jpegQuality, QObject* parent)
    : QObject(parent)
    , size_(framebufferSize)
    , injector_(injector)
    , writer_(std::move(writer))
    , jpegQuality_(std::clamp(jpegQuality, 10, 95))
{
}

void RfbSession::start()
{
    writer_(QByteArrayLiteral("RFB 003.008\n"));
}

void RfbSession::feed(const QByteArray& data)
{
    if (closed_)
        return;
    buffer_.append(data);
    process();
}

void RfbSession::consume(qsizetype count)
{
    offset_ += count;
    if (available() == 0 || offset_ > 65536) {
        buffer_.remove(0, offset_);
        offset_ = 0;
    }
}

void RfbSession::process()
{
    bool progress = true;
    while (progress && !closed_) {
        progress = false;

        switch (state_) {
        case State::WaitClientVersion: {
            if (available() < 12)
                return;
            clientVersion_ = QString::fromLatin1(buffer_.constData() + offset_, 12);
            consume(12);
            qInfo().noquote() << "[rfb] client version:" << clientVersion_.trimmed();

            if (clientVersion_.startsWith(QLatin1String("RFB 003.003"))) {
                // RFB 3.3: server sends the security type as a 32-bit value,
                // then the client sends ClientInit directly (no SecurityResult).
                QByteArray msg;
                appendU32(msg, 1); // None
                writer_(msg);
                state_ = State::WaitClientInit;
            } else {
                sendSecurityTypes();
                state_ = State::WaitSecurityType;
            }
            progress = true;
            break;
        }

        case State::WaitSecurityType: {
            if (available() < 1)
                return;
            const quint8 type = byteAt(0);
            consume(1);
            if (type != 1) {
                qWarning() << "[rfb] unsupported security type" << type;
                QByteArray msg;
                appendU32(msg, 1); // failed
                const QByteArray reason = QByteArrayLiteral("only None security is supported");
                appendU32(msg, quint32(reason.size()));
                msg.append(reason);
                writer_(msg);
                closed_ = true;
                emit closed();
                return;
            }
            QByteArray ok(4, '\0');
            writer_(ok);
            state_ = State::WaitClientInit;
            progress = true;
            break;
        }

        case State::WaitClientInit: {
            if (available() < 1)
                return;
            const quint8 shared = byteAt(0);
            Q_UNUSED(shared);
            consume(1);
            sendServerInit();
            state_ = State::Running;
            progress = true;
            break;
        }

        case State::Running:
            progress = processRunning();
            break;
        }
    }
}

bool RfbSession::processRunning()
{
    if (available() < 1)
        return false;

    const quint8 type = byteAt(0);
    switch (type) {
    case 0: { // SetPixelFormat
        if (available() < 20)
            return false;
        parsePixelFormat(buffer_.mid(offset_ + 4, 16));
        consume(20);
        return true;
    }
    case 2: { // SetEncodings
        if (available() < 4)
            return false;
        const quint16 count = readU16(buffer_, offset_ + 2);
        const qsizetype total = 4 + qsizetype(count) * 4;
        if (available() < total)
            return false;
        QStringList encodings;
        tightEnabled_ = false;
        jpegEnabled_ = false;
        for (quint16 i = 0; i < count; ++i) {
            const qint32 encoding = qint32(readU32(buffer_, offset_ + 4 + qsizetype(i) * 4));
            encodings << QString::number(encoding);
            if (encoding == 7) // Tight (we use its JPEG filter)
                tightEnabled_ = true;
            if (encoding >= -32 && encoding <= -23) { // JPEG quality pseudo-encodings
                jpegEnabled_ = true;
                jpegQuality_ = std::clamp(20 + (encoding + 32) * 8, 20, 95);
            }
        }
        qInfo().noquote() << "[rfb] SetEncodings:" << encodings.join(',')
                          << "tight:" << tightEnabled_ << "jpeg:" << jpegEnabled_
                          << "jpeg-quality:" << jpegQuality_;
        consume(total);
        return true;
    }
    case 3: { // FramebufferUpdateRequest
        if (available() < 10)
            return false;
        const quint8 incremental = byteAt(1);
        const quint16 x = readU16(buffer_, offset_ + 2);
        const quint16 y = readU16(buffer_, offset_ + 4);
        const quint16 w = readU16(buffer_, offset_ + 6);
        const quint16 h = readU16(buffer_, offset_ + 8);
        requestRect_ = QRect(x, y, w, h).intersected(QRect(QPoint(0, 0), size_));
        requestIncremental_ = incremental != 0;
        pending_ = true;
        consume(10);
        if (incremental == 0)
            qInfo() << "[rfb] full frame requested:" << requestRect_;
        return true;
    }
    case 4: { // KeyEvent
        if (available() < 8)
            return false;
        const bool down = byteAt(1) != 0;
        const quint32 keysym = readU32(buffer_, offset_ + 4);
        consume(8);
        if (injector_)
            injector_->keyEvent(down, keysym);
        return true;
    }
    case 5: { // PointerEvent
        if (available() < 6)
            return false;
        const quint8 mask = byteAt(1);
        const quint16 x = readU16(buffer_, offset_ + 2);
        const quint16 y = readU16(buffer_, offset_ + 4);
        consume(6);
        if (injector_)
            injector_->pointerEvent(mask, x, y);
        return true;
    }
    case 6: { // ClientCutText
        if (available() < 8)
            return false;
        const quint32 length = readU32(buffer_, offset_ + 4);
        if (available() < 8 + qsizetype(length))
            return false;
        const QByteArray text = buffer_.mid(offset_ + 8, length);
        consume(8 + qsizetype(length));
        if (injector_)
            injector_->clientCutText(text);
        return true;
    }
    default:
        qWarning() << "[rfb] unknown client message type" << type;
        closed_ = true;
        emit closed();
        return false;
    }
}

void RfbSession::sendSecurityTypes()
{
    QByteArray msg;
    msg.append(char(1)); // number of security types
    msg.append(char(1)); // None
    writer_(msg);
}

void RfbSession::sendServerInit()
{
    QByteArray msg;
    appendU16(msg, quint16(size_.width()));
    appendU16(msg, quint16(size_.height()));
    appendPixelFormat(msg, pixelFormat_);
    const QByteArray name = QByteArrayLiteral("rda-m2 C++/Qt");
    appendU32(msg, quint32(name.size()));
    msg.append(name);
    writer_(msg);
    qInfo() << "[rfb] ServerInit" << size_ << name;
}

void RfbSession::parsePixelFormat(const QByteArray& data)
{
    PixelFormat pf;
    pf.bitsPerPixel = quint8(data[0]);
    pf.depth = quint8(data[1]);
    pf.bigEndian = quint8(data[2]);
    pf.trueColor = quint8(data[3]);
    pf.redMax = readU16(data, 4);
    pf.greenMax = readU16(data, 6);
    pf.blueMax = readU16(data, 8);
    pf.redShift = quint8(data[10]);
    pf.greenShift = quint8(data[11]);
    pf.blueShift = quint8(data[12]);

    if (!pf.trueColor || (pf.bitsPerPixel != 16 && pf.bitsPerPixel != 32)) {
        qWarning() << "[rfb] unsupported pixel format (bpp" << pf.bitsPerPixel
                   << "), falling back to 32bpp";
        pixelFormat_ = PixelFormat{};
        return;
    }

    pixelFormat_ = pf;
    qInfo() << "[rfb] pixel format:" << pf.bitsPerPixel << "bpp"
            << "shifts" << pf.redShift << pf.greenShift << pf.blueShift
            << "bigEndian" << pf.bigEndian;
}

void RfbSession::offerFrame(const QImage& frame)
{
    if (!pending_ || closed_)
        return;
    pending_ = false;
    sendFrame(frame);
}

QByteArray RfbSession::encodeTightJpeg(const QImage& image, const QRect& rect) const
{
    const QImage sub = image.copy(rect);
    QBuffer buffer;
    buffer.open(QIODevice::WriteOnly);
    if (!sub.save(&buffer, "JPEG", jpegQuality_))
        return {};
    const QByteArray jpeg = buffer.data();
    if (jpeg.isEmpty())
        return {};

    QByteArray out;
    out.reserve(jpeg.size() + 4);
    // Tight encoding: control byte 0x90 selects the JPEG filter and requests
    // no zlib stream resets. A compact 1-3 byte length follows, then JPEG data.
    out.append(char(0x90));
    quint32 remaining = quint32(jpeg.size());
    do {
        quint8 byte = remaining & 0x7f;
        remaining >>= 7;
        if (remaining)
            byte |= 0x80;
        out.append(char(byte));
    } while (remaining);
    out.append(jpeg);
    return out;
}

void RfbSession::sendFrame(const QImage& source)
{
    if (source.isNull())
        return;

    QImage image = source;
    if (image.size() != size_)
        image = image.scaled(size_, Qt::IgnoreAspectRatio, Qt::FastTransformation);
    if (image.format() != QImage::Format_RGB32)
        image = image.convertToFormat(QImage::Format_RGB32);

    const QRect full(QPoint(0, 0), size_);
    QRect region = requestRect_.isEmpty() ? full : requestRect_.intersected(full);
    if (region.isEmpty())
        region = full;

    // A non-incremental request must return every pixel of the region, and the
    // very first frame must be lossless so a fresh client has a clean base.
    const bool forceFull = !requestIncremental_ || !dirty_.hasPrevious();
    const QVector<QRect> rects = dirty_.changedRects(image, region, forceFull);
    // A Tight-capable client only expects JPEG when it also signalled a JPEG
    // quality level via the -32..-23 pseudo-encodings.
    const bool allowJpeg = tightEnabled_ && jpegEnabled_ && !forceFull;

    QByteArray msg;
    msg.reserve(4 + rects.size() * (12 + 512));
    msg.append('\0'); // FramebufferUpdate
    msg.append('\0'); // padding
    appendU16(msg, quint16(rects.size()));

    for (const QRect& rect : rects) {
        QByteArray payload;
        quint32 encoding = 0;
        if (allowJpeg && rect.width() * rect.height() >= 32 * 32) {
            payload = encodeTightJpeg(image, rect);
            if (!payload.isEmpty())
                encoding = 7; // Tight
        }
        if (encoding == 0)
            payload = encodePixels(image, rect, pixelFormat_);

        appendU16(msg, quint16(rect.x()));
        appendU16(msg, quint16(rect.y()));
        appendU16(msg, quint16(rect.width()));
        appendU16(msg, quint16(rect.height()));
        appendU32(msg, encoding);
        msg.append(payload);
    }

    writer_(msg);
    ++framesSent_;
    bytesSent_ += quint64(msg.size());
    if (framesSent_ == 1 || framesSent_ % 60 == 0) {
        qInfo().noquote() << "[rfb] update" << framesSent_ << "rects:" << rects.size()
                          << "bytes:" << msg.size() << "total:" << bytesSent_;
    }
}

} // namespace rda
