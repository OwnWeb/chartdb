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
    id: string;
    source: number;
    target: number;
    /** Distance from the top of the box to the linked field. */
    sourceAnchorY: number;
    targetAnchorY: number;
}

export type Segment = readonly [Point, Point];

export const LEFT = -1;
export const RIGHT = 1;
export type Side = typeof LEFT | typeof RIGHT;

/**
 * The length of the stub that leaves a table before the line turns: the
 * offset relationship-edge.tsx gives to a link with its cardinality shown.
 */
export const DEFAULT_ROUTE_STUB = 35;
/** Two parallel lines closer than this read as one. */
const LANE_WIDTH = 8;
const LANE_GAP: Size = { width: LANE_WIDTH, height: LANE_WIDTH };
const NO_GAP: Size = { width: 0, height: 0 };

export interface Anchor extends Point {
    side: Side;
}

/**
 * How the canvas links two tables: by their left or right sides only, with
 * one vertical part in between.
 */
export interface Route {
    source: Anchor;
    target: Anchor;
    /**
     * Where the vertical part is drawn when the link is alone. Undefined when
     * the tables are too close for a single turn and the line goes around.
     */
    turnX?: number;
}

export const boxesOverlap = (first: Box, second: Box, gap: Size): boolean =>
    first.x < second.x + second.width + gap.width &&
    second.x < first.x + first.width + gap.width &&
    first.y < second.y + second.height + gap.height &&
    second.y < first.y + first.height + gap.height;

/** True for a single value strictly inside the other range as well. */
export const rangesOverlap = (
    firstStart: number,
    firstEnd: number,
    secondStart: number,
    secondEnd: number
): boolean =>
    Math.max(firstStart, firstEnd) > Math.min(secondStart, secondEnd) &&
    Math.max(secondStart, secondEnd) > Math.min(firstStart, firstEnd);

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

export const isLoop = ({ source, target }: Route): boolean =>
    source.side === target.side;

const turnXBetween = (
    source: Anchor,
    target: Anchor,
    stub: number
): number | undefined => {
    if (source.side === target.side) {
        return source.side === LEFT
            ? Math.min(source.x, target.x) - stub
            : Math.max(source.x, target.x) + stub;
    }

    const sourceStubX = source.x + source.side * stub;
    const targetStubX = target.x + target.side * stub;
    const facesTarget = Math.sign(targetStubX - sourceStubX) === source.side;
    return facesTarget ? (source.x + target.x) / 2 : undefined;
};

export const routeOf = (
    link: LayoutLink,
    boxes: Box[],
    stub: number = DEFAULT_ROUTE_STUB
): Route => {
    const { source, target } = closestAnchors(
        sideAnchors(boxes[link.source], link.sourceAnchorY),
        sideAnchors(boxes[link.target], link.targetAnchorY)
    );
    return { source, target, turnX: turnXBetween(source, target, stub) };
};

/** The same loop, drawn along the other side of its two tables. */
export const loopOnOtherSide = (
    route: Route,
    link: LayoutLink,
    boxes: Box[],
    stub: number = DEFAULT_ROUTE_STUB
): Route => {
    const otherSide = route.source.side === LEFT ? RIGHT : LEFT;
    const anchorOf = (box: Box, anchorY: number) =>
        sideAnchors(box, anchorY).find(({ side }) => side === otherSide)!;
    const source = anchorOf(boxes[link.source], link.sourceAnchorY);
    const target = anchorOf(boxes[link.target], link.targetAnchorY);

    return { source, target, turnX: turnXBetween(source, target, stub) };
};

/** The corners of the line, with its vertical part moved to a lane if any. */
export const pathOf = (
    { source, target, turnX: defaultTurnX }: Route,
    turnX: number | undefined = defaultTurnX,
    stub: number = DEFAULT_ROUTE_STUB
): Point[] => {
    if (turnX !== undefined) {
        return [
            source,
            { x: turnX, y: source.y },
            { x: turnX, y: target.y },
            target,
        ];
    }

    const sourceStubX = source.x + source.side * stub;
    const targetStubX = target.x + target.side * stub;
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

/** A line as drawn, ready to be compared with the others. */
export interface DrawnRoute {
    link: LayoutLink;
    segments: Segment[];
    /** Checked first: most pairs of lines are nowhere near each other. */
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

export const drawRoute = (link: LayoutLink, points: Point[]): DrawnRoute => ({
    link,
    segments: points
        .slice(1)
        .map((point, index) => [points[index], point] as const),
    bounds: boundsOfPoints(points),
});

export const routeLength = (route: DrawnRoute): number =>
    route.segments.reduce(
        (total, [start, end]) =>
            total + Math.abs(end.x - start.x) + Math.abs(end.y - start.y),
        0
    );

/**
 * Segments are horizontal or vertical: two of them cross when their extents
 * overlap on both axes, which two parallel segments never do.
 */
export const segmentsCross = (first: Segment, second: Segment): boolean =>
    rangesOverlap(first[0].x, first[1].x, second[0].x, second[1].x) &&
    rangesOverlap(first[0].y, first[1].y, second[0].y, second[1].y);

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

const isSamePoint = (first: Point, second: Point): boolean =>
    first.x === second.x && first.y === second.y;

const endsOf = (route: DrawnRoute): Point[] => [
    route.segments[0][0],
    route.segments[route.segments.length - 1][1],
];

/**
 * Two links of the same field can only arrive on it by the same last
 * stretch: that one is not a mix-up, the reader knows where both lead.
 */
const meetOnSharedField = (
    first: DrawnRoute,
    firstSegment: Segment,
    second: DrawnRoute,
    secondSegment: Segment
): boolean =>
    endsOf(first).some(
        (end) =>
            endsOf(second).some((otherEnd) => isSamePoint(end, otherEnd)) &&
            firstSegment.some((point) => isSamePoint(point, end)) &&
            secondSegment.some((point) => isSamePoint(point, end))
    );

const mayTouch = (first: DrawnRoute, second: DrawnRoute): boolean =>
    boxesOverlap(first.bounds, second.bounds, LANE_GAP);

export const countCrossings = (
    first: DrawnRoute,
    second: DrawnRoute
): number =>
    mayTouch(first, second)
        ? first.segments.reduce(
              (crossings, segment) =>
                  crossings +
                  second.segments.filter((otherSegment) =>
                      segmentsCross(segment, otherSegment)
                  ).length,
              0
          )
        : 0;

/** Two lines drawn on top of each other cannot be told apart. */
export const areDrawnOnEachOther = (
    first: DrawnRoute,
    second: DrawnRoute
): boolean =>
    mayTouch(first, second) &&
    first.segments.some((segment) =>
        second.segments.some(
            (otherSegment) =>
                segmentsShareLane(segment, otherSegment) &&
                !meetOnSharedField(first, segment, second, otherSegment)
        )
    );

export const runsBehind = (route: DrawnRoute, box: Box): boolean =>
    boxesOverlap(route.bounds, box, NO_GAP) &&
    route.segments.some(
        ([start, end]) =>
            rangesOverlap(start.x, end.x, box.x, box.x + box.width) &&
            rangesOverlap(start.y, end.y, box.y, box.y + box.height)
    );
