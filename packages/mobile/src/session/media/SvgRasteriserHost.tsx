import { useEffect, useMemo, useRef, useSyncExternalStore, type ReactElement } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { parse } from "react-native-svg";

import type { RasterJob } from "./svg-raster";
import { svgRasteriser } from "./svg-raster-store";

/** Parsed for drawing; null when react-native-svg can't parse it. */
function parseSvg(xml: string): ReturnType<typeof parse> {
    try {
        return parse(xml);
    } catch {
        return null;
    }
}

/** Draws one job, hidden, and reports its PNG once laid out. */
function RasterCanvas(props: {
    job: RasterJob;
    onDone: (id: number, base64: string | null) => void;
}): ReactElement | null {
    const { job, onDone } = props;
    const ref = useRef<Svg>(null);
    const captured = useRef(false);
    const ast = useMemo(() => parseSvg(job.xml), [job.xml]);

    useEffect(() => {
        if (ast === null) onDone(job.id, null);
    }, [ast, job.id, onDone]);

    if (ast === null) return null;
    const capture = () => {
        const svg = ref.current;
        if (captured.current || svg === null) return;
        captured.current = true;
        // The native side draws the view's own bounds into an image of this size (in points,
        // at the screen's scale); it calls back with nothing when drawing failed.
        svg.toDataURL((base64?: string) => onDone(job.id, base64 || null), {
            width: job.width,
            height: job.height,
        });
    };
    return (
        <View pointerEvents="none" style={styles.hidden}>
            <Svg ref={ref} {...ast.props} width={job.width} height={job.height} onLayout={capture}>
                {ast.children}
            </Svg>
        </View>
    );
}

/**
 * Draws the SVG rasteriser's jobs (see `svg-raster.ts`) in a view nobody sees. Mount it once,
 * near the app root.
 */
export function SvgRasteriserHost(): ReactElement | null {
    const rasteriser = svgRasteriser();
    const job = useSyncExternalStore(rasteriser.subscribe, rasteriser.current);
    if (job === null) return null;
    return <RasterCanvas key={job.id} job={job} onDone={rasteriser.complete} />;
}

const styles = StyleSheet.create({
    hidden: { position: "absolute", left: 0, top: 0, opacity: 0 },
});
