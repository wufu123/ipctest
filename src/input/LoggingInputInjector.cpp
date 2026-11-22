#include "rda/input/InputInjector.h"

#include "rda/input/InputState.h"

#include <QDebug>

namespace rda {

namespace {

class LoggingInjector : public InputInjector {
public:
    LoggingInjector(InputState& state, bool verbose)
        : state_(state)
        , verbose_(verbose)
    {
    }

    void pointerEvent(int mask, int x, int y) override
    {
        state_.x = x;
        state_.y = y;
        state_.buttons = mask;
        ++state_.events;

        if (verbose_ && mask != lastMask_)
            qInfo("[input] pointer mask=%d at %d,%d", mask, x, y);
        lastMask_ = mask;
    }

    void keyEvent(bool down, quint32 keysym) override
    {
        state_.lastKey = keysym;
        state_.keyDown = down;
        ++state_.events;
        if (verbose_)
            qInfo("[input] key %s keysym=0x%x", down ? "down" : "up", keysym);
    }

    void clientCutText(const QByteArray& text) override
    {
        if (verbose_)
            qInfo("[input] client clipboard: %lld bytes", static_cast<long long>(text.size()));
    }

private:
    InputState& state_;
    bool verbose_ = false;
    int lastMask_ = 0;
};

} // namespace

std::unique_ptr<InputInjector> createLoggingInjector(InputState& state, bool verbose)
{
    return std::make_unique<LoggingInjector>(state, verbose);
}

} // namespace rda
