#pragma once

#include <QByteArray>
#include <QString>
#include <QtGlobal>

#include <memory>

namespace rda {

struct InputState;

class InputInjector {
public:
    virtual ~InputInjector() = default;

    // mask: bit0=left, bit1=middle, bit2=right, bit3=wheel-up, bit4=wheel-down
    virtual void pointerEvent(int mask, int x, int y) = 0;
    // keysym: X11 keysym value as sent by RFB clients
    virtual void keyEvent(bool down, quint32 keysym) = 0;
    virtual void clientCutText(const QByteArray& text) = 0;
};

std::unique_ptr<InputInjector> createLoggingInjector(InputState& state, bool verbose);

// Returns nullptr and fills `error` when X11/XTest is unavailable.
std::unique_ptr<InputInjector> createX11Injector(InputState& state, QString* error);

} // namespace rda
