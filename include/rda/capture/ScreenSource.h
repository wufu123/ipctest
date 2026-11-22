#pragma once

#include <QImage>
#include <QSize>
#include <QString>

#include <memory>

namespace rda {

struct InputState;

class ScreenSource {
public:
    virtual ~ScreenSource() = default;

    virtual bool start(QString* error) = 0;
    virtual QSize size() const = 0;
    virtual QImage grab() = 0;
    virtual QString name() const = 0;
};

std::unique_ptr<ScreenSource> createSyntheticSource(const QSize& size, InputState* input);
std::unique_ptr<ScreenSource> createQtScreenSource();

} // namespace rda
