#include "rda/capture/ScreenSource.h"

#include <QGuiApplication>
#include <QPixmap>
#include <QScreen>

namespace rda {

namespace {

class QtScreenSource : public ScreenSource {
public:
    bool start(QString* error) override
    {
        QScreen* screen = QGuiApplication::primaryScreen();
        if (!screen) {
            if (error)
                *error = QStringLiteral("no screen available (headless session?)");
            return false;
        }
        screen_ = screen;
        size_ = screen->geometry().size();
        if (size_.isEmpty()) {
            if (error)
                *error = QStringLiteral("primary screen has an empty size");
            return false;
        }
        return true;
    }

    QSize size() const override { return size_; }
    QString name() const override { return QStringLiteral("screen"); }

    QImage grab() override
    {
        if (!screen_)
            return {};
        const QPixmap pixmap = screen_->grabWindow(0, 0, 0, size_.width(), size_.height());
        if (pixmap.isNull())
            return {};
        return pixmap.toImage().convertToFormat(QImage::Format_RGB32);
    }

private:
    QScreen* screen_ = nullptr;
    QSize size_;
};

} // namespace

std::unique_ptr<ScreenSource> createQtScreenSource()
{
    return std::make_unique<QtScreenSource>();
}

} // namespace rda
