import { drawnRoutes } from './relationship-lanes';
import {
    areDrawnOnEachOther,
    countCrossings,
    routeLength,
    runsBehind,
    type Box,
    type LayoutLink,
} from './relationship-route';

/**
 * How many pixels of line one avoided crossing is worth: more than what a
 * wider diagram or one more column adds to the lines.
 */
const CROSSING_COST = 5000;
/** Same, for two links drawn on top of each other. */
const OVERLAP_COST = 5000;
/** Same, for one line kept out from behind a table: worse than a crossing. */
const HIDDEN_LINK_COST = 20000;

export interface LayoutQuality {
    linkLength: number;
    crossings: number;
    /** Pairs of links drawn on top of each other. */
    overlaps: number;
    /** Links that run behind a table. */
    hiddenLinks: number;
}

/**
 * Judges a layout on the lines the canvas draws, not on straight lines
 * between tables: a link only leaves a table by its left or right side.
 */
export const layoutQuality = (
    boxes: Box[],
    links: LayoutLink[]
): LayoutQuality => {
    const routes = drawnRoutes(boxes, links);
    const quality: LayoutQuality = {
        linkLength: 0,
        crossings: 0,
        overlaps: 0,
        hiddenLinks: 0,
    };

    routes.forEach((route, index) => {
        quality.linkLength += routeLength(route);
        quality.hiddenLinks += boxes.some((box) => runsBehind(route, box))
            ? 1
            : 0;

        for (const other of routes.slice(index + 1)) {
            quality.crossings += countCrossings(route, other);
            quality.overlaps += areDrawnOnEachOther(route, other) ? 1 : 0;
        }
    });

    return quality;
};

/** Lower is better: short lines, few crossings, no line behind a table. */
export const layoutCost = (boxes: Box[], links: LayoutLink[]): number => {
    const quality = layoutQuality(boxes, links);
    return (
        quality.linkLength +
        quality.crossings * CROSSING_COST +
        quality.overlaps * OVERLAP_COST +
        quality.hiddenLinks * HIDDEN_LINK_COST
    );
};
