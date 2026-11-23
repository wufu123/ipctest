#pragma once

#include <QImage>
#include <QSize>
#include <QString>

#include <memory>

namespace rda {

// The server only needs these four operations; it does not care where frames
// come from. M0 has one implementation, M1 adds real screen capture.
class ScreenSource {
public:
    virtual ~ScreenSource() = default;

    virtual bool start(QString* error) = 0;
    virtual QSize size() const = 0;
    virtual QImage grab() = 0;
    virtual QString name() const = 0;
};

std::unique_ptr<ScreenSource> createSyntheticSource(const QSize& size);

} // namespace rda
