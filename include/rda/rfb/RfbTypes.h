#pragma once

#include <QByteArray>
#include <QtGlobal>

namespace rda {

inline void appendU16(QByteArray& out, quint16 value)
{
    out.append(char((value >> 8) & 0xff));
    out.append(char(value & 0xff));
}

inline void appendU32(QByteArray& out, quint32 value)
{
    out.append(char((value >> 24) & 0xff));
    out.append(char((value >> 16) & 0xff));
    out.append(char((value >> 8) & 0xff));
    out.append(char(value & 0xff));
}

inline quint16 readU16(const QByteArray& data, qsizetype offset)
{
    return quint16((quint8(data[offset]) << 8) | quint8(data[offset + 1]));
}

inline quint32 readU32(const QByteArray& data, qsizetype offset)
{
    return (quint32(quint8(data[offset])) << 24)
        | (quint32(quint8(data[offset + 1])) << 16)
        | (quint32(quint8(data[offset + 2])) << 8)
        | quint32(quint8(data[offset + 3]));
}

struct PixelFormat {
    quint8 bitsPerPixel = 32;
    quint8 depth = 24;
    quint8 bigEndian = 0;
    quint8 trueColor = 1;
    quint16 redMax = 255;
    quint16 greenMax = 255;
    quint16 blueMax = 255;
    quint8 redShift = 16;
    quint8 greenShift = 8;
    quint8 blueShift = 0;
};

inline void appendPixelFormat(QByteArray& out, const PixelFormat& pf)
{
    out.append(char(pf.bitsPerPixel));
    out.append(char(pf.depth));
    out.append(char(pf.bigEndian));
    out.append(char(pf.trueColor));
    appendU16(out, pf.redMax);
    appendU16(out, pf.greenMax);
    appendU16(out, pf.blueMax);
    out.append(char(pf.redShift));
    out.append(char(pf.greenShift));
    out.append(char(pf.blueShift));
    out.append('\0');
    out.append('\0');
    out.append('\0');
}

} // namespace rda
