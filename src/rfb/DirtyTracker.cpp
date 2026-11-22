#include "rda/rfb/DirtyTracker.h"

#include <QDebug>

#include <algorithm>
#include <cstring>

namespace rda {

DirtyTracker::DirtyTracker(int tileSize)
    : tileSize_(std::max(8, tileSize))
{
}

void DirtyTracker::reset()
{
    previous_ = QImage();
}

bool DirtyTracker::tileChanged(const QImage& current, const QRect& tile) const
{
    const int bytes = tile.width() * 4;
    for (int y = tile.y(); y <= tile.bottom(); ++y) {
        const uchar* a = current.constScanLine(y) + qsizetype(tile.x()) * 4;
        const uchar* b = previous_.constScanLine(y) + qsizetype(tile.x()) * 4;
        if (std::memcmp(a, b, size_t(bytes)) != 0)
            return true;
    }
    return false;
}

QVector<QRect> DirtyTracker::changedRects(const QImage& frame, const QRect& region,
                                          bool forceFull)
{
    const QRect area = region.intersected(frame.rect());
    if (area.isEmpty())
        return {};

    const bool sizeChanged = previous_.size() != frame.size()
        || previous_.format() != frame.format();
    if (forceFull || previous_.isNull() || sizeChanged) {
        previous_ = frame;
        return {area};
    }

    const int columns = (area.width() + tileSize_ - 1) / tileSize_;
    const int rows = (area.height() + tileSize_ - 1) / tileSize_;
    QVector<quint8> changed(columns * rows, 0);
    int changedCount = 0;

    for (int ty = 0; ty < rows; ++ty) {
        const int y0 = area.y() + ty * tileSize_;
        const int height = std::min(tileSize_, area.bottom() - y0 + 1);
        for (int tx = 0; tx < columns; ++tx) {
            const int x0 = area.x() + tx * tileSize_;
            const int width = std::min(tileSize_, area.right() - x0 + 1);
            const QRect tile(x0, y0, width, height);
            if (tileChanged(frame, tile)) {
                changed[ty * columns + tx] = 1;
                ++changedCount;
            }
        }
    }

    // Keep the update cheap: if most of the area changed, one big Raw/JPEG
    // rectangle beats hundreds of tiny ones.
    if (changedCount == 0) {
        previous_ = frame;
        return {};
    }
    if (changedCount * 2 >= columns * rows) {
        previous_ = frame;
        return {area};
    }

    // Greedily merge connected tiles into rectangles. Growing right first and
    // then down gives stable, compact rectangles for UI changes.
    QVector<quint8> visited(columns * rows, 0);
    QVector<QRect> rects;
    for (int ty = 0; ty < rows; ++ty) {
        for (int tx = 0; tx < columns; ++tx) {
            const int index = ty * columns + tx;
            if (!changed[index] || visited[index])
                continue;

            int right = tx;
            while (right + 1 < columns) {
                const int next = ty * columns + right + 1;
                if (!changed[next] || visited[next])
                    break;
                ++right;
            }

            int bottom = ty;
            while (bottom + 1 < rows) {
                bool fullRow = true;
                for (int x = tx; x <= right; ++x) {
                    const int next = (bottom + 1) * columns + x;
                    if (!changed[next] || visited[next]) {
                        fullRow = false;
                        break;
                    }
                }
                if (!fullRow)
                    break;
                ++bottom;
            }

            for (int y = ty; y <= bottom; ++y)
                for (int x = tx; x <= right; ++x)
                    visited[y * columns + x] = 1;

            const int x0 = area.x() + tx * tileSize_;
            const int y0 = area.y() + ty * tileSize_;
            const int x1 = std::min(area.right() + 1, area.x() + (right + 1) * tileSize_);
            const int y1 = std::min(area.bottom() + 1, area.y() + (bottom + 1) * tileSize_);
            rects.append(QRect(x0, y0, x1 - x0, y1 - y0));
        }
    }

    previous_ = frame;
    return rects;
}

} // namespace rda
