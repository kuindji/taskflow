/**
 * The app's SVG rasteriser, wired to expo-file-system and the screen's pixel ratio. The logic
 * lives in `svg-raster.ts`; `SvgRasteriserHost` draws its jobs.
 */
import { Directory, File, Paths } from "expo-file-system";
import { PixelRatio } from "react-native";

import { readSanitizedSvg } from "./svg-file";
import { createSvgRasteriser } from "./svg-raster";

let instance: ReturnType<typeof createSvgRasteriser> | null = null;

function deleteFile(uri: string): void {
    try {
        const file = new File(uri);
        if (file.exists) file.delete();
    } catch {
        // Already gone.
    }
}

/** One rasteriser for the app; its first use clears rasters a previous run left behind. */
export function svgRasteriser(): ReturnType<typeof createSvgRasteriser> {
    if (instance !== null) return instance;
    const directory = new Directory(Paths.cache, "svg-raster");
    try {
        if (directory.exists) directory.delete();
    } catch {
        // Unreachable: the files are cache, the system may clear them.
    }
    let written = 0;
    instance = createSvgRasteriser({
        readSvg: readSanitizedSvg,
        pixelRatio: () => PixelRatio.get(),
        writePng: async (base64) => {
            directory.create({ intermediates: true, idempotent: true });
            const file = new File(directory, `${Date.now()}-${++written}.png`);
            try {
                file.create({ overwrite: true });
                await file.write(base64, { encoding: "base64" });
            } catch (error) {
                deleteFile(file.uri);
                throw error;
            }
            return file.uri;
        },
        deleteFile,
        startTimer: (ms, fire) => {
            const timer = setTimeout(fire, ms);
            return () => clearTimeout(timer);
        },
    });
    return instance;
}
