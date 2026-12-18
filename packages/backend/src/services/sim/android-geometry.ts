import type { SimRotation } from "@taskflow/shared";

function clamp01(value: number): number {
    if (!Number.isFinite(value)) return 0;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
}

/**
 * Maps normalized display coordinates `(u, v)` in `[0, 1] x [0, 1]` on the
 * rotated Android screenshot back to the emulator's physical portrait
 * framebuffer axes `[0, physW - 1] x [0, physH - 1]`.
 *
 * Android Emulator `SkinRotation`:
 * - 0 = PORTRAIT (0 deg)
 * - 1 = LANDSCAPE (90 deg CCW display; physical top is on the right -> u_phys = 1 - v, v_phys = u)
 * - 2 = REVERSE_PORTRAIT (180 deg)
 * - 3 = REVERSE_LANDSCAPE (270 deg CCW / 90 deg CW -> u_phys = v, v_phys = 1 - u)
 */
export function mapAndroidDisplayToPhysical(
    u: number,
    v: number,
    rotation: SimRotation,
    physW: number,
    physH: number,
): { x: number; y: number } {
    const nu = clamp01(u);
    const nv = clamp01(v);
    const maxX = Math.max(0, physW - 1);
    const maxY = Math.max(0, physH - 1);

    let pxNorm: number;
    let pyNorm: number;
    switch (rotation) {
        case 0:
            pxNorm = nu;
            pyNorm = nv;
            break;
        case 1:
            pxNorm = 1 - nv;
            pyNorm = nu;
            break;
        case 2:
            pxNorm = 1 - nu;
            pyNorm = 1 - nv;
            break;
        case 3:
            pxNorm = nv;
            pyNorm = 1 - nu;
            break;
    }

    return {
        x: Math.round(pxNorm * maxX),
        y: Math.round(pyNorm * maxY),
    };
}
