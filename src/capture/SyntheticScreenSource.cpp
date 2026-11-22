#include "rda/capture/ScreenSource.h"

#include "rda/input/InputState.h"

#include <QDateTime>
#include <QElapsedTimer>
#include <QFont>
#include <QImage>
#include <QLinearGradient>
#include <QPainter>

#include <cmath>

namespace rda {

namespace {

class SyntheticSource : public ScreenSource {
public:
    SyntheticSource(QSize size, InputState* input)
        : size_(size)
        , input_(input)
    {
        timer_.start();
    }

    bool start(QString* error) override
    {
        Q_UNUSED(error);
        return true;
    }

    QSize size() const override { return size_; }
    QString name() const override { return QStringLiteral("synthetic"); }

    QImage grab() override
    {
        QImage image(size_, QImage::Format_RGB32);
        QPainter painter(&image);
        painter.setRenderHint(QPainter::Antialiasing, true);

        const double t = timer_.elapsed() / 1000.0;

        // The background is static on purpose: a real desktop mostly doesn't
        // change, so the dirty tracker can shine. Only the dot, the clock and
        // the input overlay move.
        QLinearGradient gradient(0, 0, size_.width(), size_.height());
        gradient.setColorAt(0.0, QColor(28, 39, 64));
        gradient.setColorAt(1.0, QColor(12, 16, 28));
        painter.fillRect(QRect(QPoint(0, 0), size_), gradient);

        // Grid helps verify pixel alignment and scaling.
        painter.setPen(QPen(QColor(255, 255, 255, 28), 1));
        for (int x = 0; x < size_.width(); x += 80)
            painter.drawLine(x, 0, x, size_.height());
        for (int y = 0; y < size_.height(); y += 80)
            painter.drawLine(0, y, size_.width(), y);

        // Moving dot proves frames are actually updating.
        const int cx = int(size_.width() / 2.0 + std::cos(t * 0.9) * size_.width() * 0.32);
        const int cy = int(size_.height() / 2.0 + std::sin(t * 1.3) * size_.height() * 0.30);
        painter.setPen(Qt::NoPen);
        painter.setBrush(QColor(0, 0, 0, 90));
        painter.drawEllipse(QPoint(cx + 8, cy + 8), 70, 70);
        painter.setBrush(QColor(255, 235, 59));
        painter.drawEllipse(QPoint(cx, cy), 70, 70);

        painter.setPen(QColor(255, 255, 255));
        QFont title(QStringLiteral("DejaVu Sans"), 26, QFont::Bold);
        painter.setFont(title);
        painter.drawText(QRect(0, 70, size_.width(), 50), Qt::AlignHCenter,
                         QStringLiteral("rda M2 - C++/Qt RFB Server"));
        QFont subtitle(QStringLiteral("DejaVu Sans"), 14);
        painter.setFont(subtitle);
        painter.drawText(QRect(0, 120, size_.width(), 40), Qt::AlignHCenter,
                         QStringLiteral("Synthetic framebuffer  |  RFB 3.8  |  Raw + Tight/JPEG"));
        painter.drawText(QRect(0, size_.height() - 50, size_.width(), 30), Qt::AlignHCenter,
                         QDateTime::currentDateTime().toString(QStringLiteral("yyyy-MM-dd HH:mm:ss.zzz")));

        // Feedback for remote input events.
        if (input_) {
            const int x = input_->x.load();
            const int y = input_->y.load();
            painter.setPen(QPen(QColor(0, 255, 180), 2));
            painter.drawLine(x - 14, y, x + 14, y);
            painter.drawLine(x, y - 14, x, y + 14);
            painter.setPen(QColor(230, 240, 255));
            painter.drawText(20, 40,
                             QStringLiteral("pointer: %1,%2  buttons: %3  events: %4")
                                 .arg(x)
                                 .arg(y)
                                 .arg(input_->buttons.load())
                                 .arg(input_->events.load()));
            painter.drawText(20, 62,
                             QStringLiteral("last key: 0x%1 %2")
                                 .arg(input_->lastKey.load(), 0, 16)
                                 .arg(input_->keyDown.load() ? QStringLiteral("down")
                                                             : QStringLiteral("up")));
        }

        painter.drawText(20, size_.height() - 20,
                         QStringLiteral("frame ~%1").arg(timer_.elapsed() * 30 / 1000));
        return image;
    }

private:
    QSize size_;
    InputState* input_ = nullptr;
    QElapsedTimer timer_;
};

} // namespace

std::unique_ptr<ScreenSource> createSyntheticSource(const QSize& size, InputState* input)
{
    return std::make_unique<SyntheticSource>(size, input);
}

} // namespace rda
