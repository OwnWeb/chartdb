export interface Point {
    x: number;
    y: number;
}

export interface Size {
    width: number;
    height: number;
}

export type Box = Point & Size;

/** A relationship between two boxes, given by their index in the layout. */
export interface LayoutLink {
    source: number;
    target: number;
    /** Distance from the top of the box to the linked field. */
    sourceAnchorY: number;
    targetAnchorY: number;
}

type Segment = readonly [Point, Point];

const LEFT = -1;
const RIGHT = 1;
/**
 * The length of the stub that leaves a table before the line turns: the
 * offset relationship-edge.tsx gives to a first link with its cardinality.
 */
const ROUTE_STUB = 35;
/** Two parallel lines closer than this read as one. */
const LANE_WIDTH = 8;
const LANE_GAP: Size = { width: LANE_WIDTH, height: LANE_WIDTH };
const NO_GAP: Size = { width: 0, height: 0 };
/** How many pixels of line one avoided crossing is worth. */
const CROSSING_COST = 600;
/** Same, for two unrelated links drawn on top of each other. */
const SHARED_LANE_COST = 600;
/** Same, for one line kept out from behind a table. */
const HIDDEN_LINK_COST = 3000;

export const boxesOverlap = (first: Box, second: Box, gap: Size): boolean =>
    first.x < second.x + second.width + gap.width &&
    second.x < first.x + first.width + gap.width &&
    first.y < second.y + second.height + gap.height &&
    second.y < first.y + first.height + gap.height;

interface Anchor extends Point {
    side: typeof LEFT | typeof RIGHT;
}

const sideAnchors = (box: Box, anchorY: number): Anchor[] => [
    { side: LEFT, x: box.x, y: box.y + anchorY },
    { side: RIGHT, x: box.x + box.width, y: box.y + anchorY },
];

/** The canvas links the two closest sides, left to left on a tie. */
const closestAnchors = (sources: Anchor[], targets: Anchor[]) => {
    const pairs = sources.flatMap((source) =>
        targets.map((target) => ({ source, target }))
    );
    return pairs.reduce((closest, pair) =>
        Math.abs(pair.source.x - pair.target.x) <
        Math.abs(closest.source.x - closest.target.x)
            ? pair
            : closest
    );
};

/**
 * The line the canvas draws for a relationship: it leaves a table by its left
 * or right side only, so the layout is judged on these paths rather than on
 * straight lines between tables.
 */
const pathOf = (link: LayoutLink, boxes: Box[]): Point[] => {
    const { source, target } = closestAnchors(
        sideAnchors(boxes[link.source], link.sourceAnchorY),
        sideAnchors(boxes[link.target], link.targetAnchorY)
    );
    const sourceStubX = source.x + source.side * ROUTE_STUB;
    const targetStubX = target.x + target.side * ROUTE_STUB;

    if (source.side === target.side) {
        const turnX =
            source.side === LEFT
                ? Math.min(sourceStubX, targetStubX)
                : Math.max(sourceStubX, targetStubX);
        return [
            source,
            { x: turnX, y: source.y },
            { x: turnX, y: target.y },
            target,
        ];
    }

    const facesTarget = Math.sign(targetStubX - sourceStubX) === source.side;
    if (facesTarget) {
        const turnX = (sourceStubX + targetStubX) / 2;
        return [
            source,
            { x: turnX, y: source.y },
            { x: turnX, y: target.y },
            target,
        ];
    }

    const turnY = (source.y + target.y) / 2;
    return [
        source,
        { x: sourceStubX, y: source.y },
        { x: sourceStubX, y: turnY },
        { x: targetStubX, y: turnY },
        { x: targetStubX, y: target.y },
        target,
    ];
};

interface Route {
    link: LayoutLink;
    segments: Segment[];
    /** Checked first: most pairs of routes are nowhere near each other. */
    bounds: Box;
}

const boundsOfPoints = (points: Point[]): Box => {
    const left = Math.min(...points.map((point) => point.x));
    const top = Math.min(...points.map((point) => point.y));
    return {
        x: left,
        y: top,
        width: Math.max(...points.map((point) => point.x)) - left,
        height: Math.max(...points.map((point) => point.y)) - top,
    };
};

const routeBetween = (link: LayoutLink, boxes: Box[]): Route => {
    const points = pathOf(link, boxes);
    return {
        link,
        segments: points
            .slice(1)
            .map((point, index) => [points[index], point] as const),
        bounds: boundsOfPoints(points),
    };
};

const segmentLength = ([start, end]: Segment): number =>
    Math.abs(end.x - start.x) + Math.abs(end.y - start.y);

/** True for a single value strictly inside the other range as well. */
const rangesOverlap = (
    firstStart: number,
    firstEnd: number,
    secondStart: number,
    secondEnd: number
): boolean =>
    Math.max(firstStart, firstEnd) > Math.min(secondStart, secondEnd) &&
    Math.max(secondStart, secondEnd) > Math.min(firstStart, firstEnd);

/**
 * Segments are horizontal or vertical: two of them cross when their extents
 * overlap on both axes, which two parallel segments never do.
 */
const segmentsCross = (first: Segment, second: Segment): boolean =>
    rangesOverlap(first[0].x, first[1].x, second[0].x, second[1].x) &&
    rangesOverlap(first[0].y, first[1].y, second[0].y, second[1].y);

const segmentRunsBehind = ([start, end]: Segment, box: Box): boolean =>
    rangesOverlap(start.x, end.x, box.x, box.x + box.width) &&
    rangesOverlap(start.y, end.y, box.y, box.y + box.height);

const segmentsShareLane = (first: Segment, second: Segment): boolean => {
    const sharesLaneAlong = (along: 'x' | 'y', across: 'x' | 'y') =>
        first[0][across] === first[1][across] &&
        second[0][across] === second[1][across] &&
        Math.abs(first[0][across] - second[0][across]) < LANE_WIDTH &&
        rangesOverlap(
            first[0][along],
            first[1][along],
            second[0][along],
            second[1][along]
        );

    return sharesLaneAlong('x', 'y') || sharesLaneAlong('y', 'x');
};

const haveCommonTable = (first: LayoutLink, second: LayoutLink): boolean =>
    [first.source, first.target].some(
        (table) => table === second.source || table === second.target
    );

const countCrossings = (first: Route, second: Route): number =>
    first.segments.reduce(
        (crossings, segment) =>
            crossings +
            second.segments.filter((otherSegment) =>
                segmentsCross(segment, otherSegment)
            ).length,
        0
    );

/**
 * Two links of the same table may merge: both still lead to that table. Two
 * links without a common table drawn on one line cannot be told apart.
 */
const shareLane = (first: Route, second: Route): boolean =>
    !haveCommonTable(first.link, second.link) &&
    first.segments.some((segment) =>
        second.segments.some((otherSegment) =>
            segmentsShareLane(segment, otherSegment)
        )
    );

const isHidden = (route: Route, boxes: Box[]): boolean =>
    boxes.some(
        (box) =>
            boxesOverlap(route.bounds, box, NO_GAP) &&
            route.segments.some((segment) => segmentRunsBehind(segment, box))
    );

export interface LayoutQuality {
    linkLength: number;
    crossings: number;
    sharedLanes: number;
    hiddenLinks: number;
}

export const layoutQuality = (
    boxes: Box[],
    links: LayoutLink[]
): LayoutQuality => {
    const routes = links.map((link) => routeBetween(link, boxes));
    const quality: LayoutQuality = {
        linkLength: 0,
        crossings: 0,
        sharedLanes: 0,
        hiddenLinks: 0,
    };

    routes.forEach((route, index) => {
        quality.linkLength += route.segments.reduce(
            (total, segment) => total + segmentLength(segment),
            0
        );
        quality.hiddenLinks += isHidden(route, boxes) ? 1 : 0;

        for (let other = index + 1; other < routes.length; other++) {
            if (!boxesOverlap(route.bounds, routes[other].bounds, LANE_GAP)) {
                continue;
            }
            quality.crossings += countCrossings(route, routes[other]);
            quality.sharedLanes += shareLane(route, routes[other]) ? 1 : 0;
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
        quality.sharedLanes * SHARED_LANE_COST +
        quality.hiddenLinks * HIDDEN_LINK_COST
    );
};
