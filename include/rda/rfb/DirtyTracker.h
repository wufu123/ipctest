#pragma once

#include <QImage>
#include <QRect>
#include <QVector>

namespace rda {

// Compares two consecutive frames tile by tile and reports the rectangles
// that actually changed. The previous frame is kept as a shallow QImage copy:
// as long as nobody paints on the incoming frame, no pixels are duplicated.
class DirtyTracker {
public:
    explicit DirtyTracker(int tileSize = 32);

    void reset();
    bool hasPrevious() const { return !previous_.isNull(); }

    // `region` is the area the client asked for. When `forceFull` is true, or
    // there is no usable previous frame, the whole region is reported.
    QVector<QRect> changedRects(const QImage& frame, const QRect& region, bool forceFull);

private:
    bool tileChanged(const QImage& current, const QRect& tile) const;

    int tileSize_;
    QImage previous_;
};

} // namespace rda
