#include "rda/capture/ScreenSource.h"

#include <QDateTime>
#include <QElapsedTimer>
#include <QFont>
#include <QLinearGradient>
#include <QPainter>
#include <QPen>

#include <cmath>

namespace rda {
namespace {

class SyntheticSource final : public ScreenSource {
public:
    explicit SyntheticSource(QSize size)
        : size_(size)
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

        QLinearGradient gradient(0, 0, size_.width(), size_.height());
        gradient.setColorAt(0.0, QColor::fromHsvF(std::fmod(t * 0.05, 1.0), 0.55, 0.35));
        gradient.setColorAt(1.0, QColor::fromHsvF(std::fmod(t * 0.05 + 0.35, 1.0), 0.75, 0.15));
        painter.fillRect(QRect(QPoint(0, 0), size_), gradient);

        // The grid makes scaling and coordinate errors visible.
        painter.setPen(QPen(QColor(255, 255, 255, 28), 1));
        for (int x = 0; x < size_.width(); x += 80)
            painter.drawLine(x, 0, x, size_.height());
        for (int y = 0; y < size_.height(); y += 80)
            painter.drawLine(0, y, size_.width(), y);

        // Time-driven motion does not depend on the capture rate.
        const int cx = int(size_.width() / 2.0
                           + std::cos(t * 0.9) * size_.width() * 0.32);
        const int cy = int(size_.height() / 2.0
                           + std::sin(t * 1.3) * size_.height() * 0.30);
        painter.setPen(Qt::NoPen);
        painter.setBrush(QColor(255, 235, 59));
        painter.drawEllipse(QPoint(cx, cy), 70, 70);

        painter.setPen(QColor(255, 255, 255));
        painter.setFont(QFont(QStringLiteral("DejaVu Sans"), 24, QFont::Bold));
        painter.drawText(QRect(0, 70, size_.width(), 50), Qt::AlignHCenter,
                         QStringLiteral("rda M0 - synthetic framebuffer"));
        painter.drawText(QRect(0, size_.height() - 50, size_.width(), 30),
                         Qt::AlignHCenter,
                         QDateTime::currentDateTime().toString(
                             QStringLiteral("yyyy-MM-dd HH:mm:ss.zzz")));

        return image;
    }

private:
    QSize size_;
    QElapsedTimer timer_;
};

} // namespace

std::unique_ptr<ScreenSource> createSyntheticSource(const QSize& size)
{
    return std::make_unique<SyntheticSource>(size);
}

} // namespace rda
