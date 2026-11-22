#include "rda/input/InputInjector.h"

#include "rda/input/InputState.h"

#include <QDebug>

#ifdef RDA_HAVE_X11
#include <X11/Xlib.h>
#include <X11/extensions/XTest.h>
#include <X11/keysym.h>
#endif

namespace rda {

#ifdef RDA_HAVE_X11

namespace {

class X11Injector : public InputInjector {
public:
    X11Injector(Display* display, InputState& state)
        : display_(display)
        , state_(state)
    {
    }

    ~X11Injector() override
    {
        if (display_)
            XCloseDisplay(display_);
    }

    void pointerEvent(int mask, int x, int y) override
    {
        state_.x = x;
        state_.y = y;
        state_.buttons = mask;
        ++state_.events;

        XTestFakeMotionEvent(display_, -1, x, y, CurrentTime);

        for (int bit = 0; bit < 3; ++bit) {
            const bool now = mask & (1 << bit);
            const bool was = previousMask_ & (1 << bit);
            if (now != was)
                XTestFakeButtonEvent(display_, bit + 1, now, CurrentTime);
        }

        // RFB wheel bits are momentary; X treats them as button 4/5 clicks.
        const bool wheelUp = (mask & 8) && !(previousMask_ & 8);
        const bool wheelDown = (mask & 16) && !(previousMask_ & 16);
        if (wheelUp) {
            XTestFakeButtonEvent(display_, 4, True, CurrentTime);
            XTestFakeButtonEvent(display_, 4, False, CurrentTime);
        }
        if (wheelDown) {
            XTestFakeButtonEvent(display_, 5, True, CurrentTime);
            XTestFakeButtonEvent(display_, 5, False, CurrentTime);
        }

        previousMask_ = mask;
        XFlush(display_);
    }

    void keyEvent(bool down, quint32 keysym) override
    {
        state_.lastKey = keysym;
        state_.keyDown = down;
        ++state_.events;

        const KeyCode keycode = XKeysymToKeycode(display_, KeySym(keysym));
        if (keycode)
            XTestFakeKeyEvent(display_, keycode, down ? True : False, CurrentTime);
        XFlush(display_);
    }

    void clientCutText(const QByteArray& text) override
    {
        Q_UNUSED(text);
    }

private:
    Display* display_ = nullptr;
    InputState& state_;
    int previousMask_ = 0;
};

} // namespace

#endif

std::unique_ptr<InputInjector> createX11Injector(InputState& state, QString* error)
{
#ifdef RDA_HAVE_X11
    Display* display = XOpenDisplay(nullptr);
    if (!display) {
        if (error)
            *error = QStringLiteral("cannot open X display");
        return nullptr;
    }

    int eventBase = 0;
    int errorBase = 0;
    int major = 0;
    int minor = 0;
    if (!XTestQueryExtension(display, &eventBase, &errorBase, &major, &minor)) {
        XCloseDisplay(display);
        if (error)
            *error = QStringLiteral("XTest extension is not available");
        return nullptr;
    }

    qInfo("[input] X11/XTest injection enabled");
    return std::make_unique<X11Injector>(display, state);
#else
    Q_UNUSED(state);
    if (error)
        *error = QStringLiteral("built without X11 support");
    return nullptr;
#endif
}

} // namespace rda
