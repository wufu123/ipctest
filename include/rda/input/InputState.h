#pragma once

#include <QtGlobal>

#include <atomic>

namespace rda {

// Shared between the RFB session (writer) and the synthetic screen source (reader),
// so pointer/keyboard activity is visible in the test pattern.
struct InputState {
    std::atomic<int> x{0};
    std::atomic<int> y{0};
    std::atomic<int> buttons{0};
    std::atomic<quint32> lastKey{0};
    std::atomic<bool> keyDown{false};
    std::atomic<quint64> events{0};
};

} // namespace rda
