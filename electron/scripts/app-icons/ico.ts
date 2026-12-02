// The Windows .ico container with PNG frames (Vista and later read them): a 6-byte header, a 16-byte directory
// entry per frame, then each frame's PNG bytes in order. Little-endian throughout.

interface IcoFrame {
    /** Width and height in pixels, 1–256. */
    size: number;
    png: Uint8Array;
}

const HEADER = 6;
const ENTRY = 16;

export function icoFile(frames: readonly IcoFrame[]): Uint8Array {
    const dataLength = frames.reduce((sum, frame) => sum + frame.png.byteLength, 0);
    const file = new Uint8Array(HEADER + ENTRY * frames.length + dataLength);
    const view = new DataView(file.buffer);
    view.setUint16(2, 1, true);
    view.setUint16(4, frames.length, true);

    let offset = HEADER + ENTRY * frames.length;
    frames.forEach(({ size, png }, index) => {
        if (!Number.isInteger(size) || size < 1 || size > 256) {
            throw new Error(`An ICO frame is 1–256 px, not ${String(size)}`);
        }
        const entry = HEADER + ENTRY * index;
        // A one-byte dimension: 0 means 256.
        file[entry] = size % 256;
        file[entry + 1] = size % 256;
        view.setUint16(entry + 4, 1, true);
        view.setUint16(entry + 6, 32, true);
        view.setUint32(entry + 8, png.byteLength, true);
        view.setUint32(entry + 12, offset, true);
        file.set(png, offset);
        offset += png.byteLength;
    });
    return file;
}

export function icoFrames(file: Uint8Array): IcoFrame[] {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    if (
        file.byteLength < HEADER ||
        view.getUint16(0, true) !== 0 ||
        view.getUint16(2, true) !== 1
    ) {
        throw new Error("Not an ICO file");
    }
    const count = view.getUint16(4, true);
    if (file.byteLength < HEADER + ENTRY * count) throw new Error("ICO directory is truncated");

    return Array.from({ length: count }, (_, index) => {
        const entry = HEADER + ENTRY * index;
        const length = view.getUint32(entry + 8, true);
        const offset = view.getUint32(entry + 12, true);
        if (offset + length > file.byteLength) {
            throw new Error(`ICO frame ${String(index)} runs past the end of the file`);
        }
        return { size: file[entry] || 256, png: file.slice(offset, offset + length) };
    });
}
