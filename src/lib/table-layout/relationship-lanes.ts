import {
    areDrawnOnEachOther,
    countCrossings,
    DEFAULT_ROUTE_STUB,
    drawRoute,
    isLoop,
    LEFT,
    loopOnOtherSide,
    pathOf,
    rangesOverlap,
    RIGHT,
    routeOf,
    type Box,
    type DrawnRoute,
    type LayoutLink,
    type Route,
    type Side,
} from './relationship-route';

/** Distance between the vertical parts of two links of one corridor. */
export const LANE_STEP = 14;
/** Room kept along a table for the cardinality markers of its links. */
const LANE_MARGIN = 21;
/**
 * Links whose vertical parts are closer than this share one corridor: wide
 * enough to join the loops along a table and the links to the next column.
 */
const CORRIDOR_REACH = 60;

/** The vertical part of one link, the only part a lane can move. */
interface Track {
    link: LayoutLink;
    route: Route;
    turnX: number;
    /** A lane further left or right would run behind one of its tables. */
    freeFrom: number;
    freeTo: number;
    /** The line as it is drawn when the link has its corridor for itself. */
    alone: DrawnRoute;
}

const trackOf = (link: LayoutLink, route: Route): Track | undefined => {
    if (route.turnX === undefined) {
        return undefined;
    }

    const leftX = Math.min(route.source.x, route.target.x);
    const rightX = Math.max(route.source.x, route.target.x);
    const loopSide = isLoop(route) ? route.source.side : undefined;
    return {
        link,
        route,
        turnX: route.turnX,
        freeFrom:
            loopSide === LEFT
                ? -Infinity
                : (loopSide === RIGHT ? rightX : leftX) + LANE_MARGIN,
        freeTo:
            loopSide === RIGHT
                ? Infinity
                : (loopSide === LEFT ? leftX : rightX) - LANE_MARGIN,
        alone: drawRoute(link, pathOf(route)),
    };
};

const runAlongEachOther = (first: Track, second: Track): boolean =>
    Math.abs(first.turnX - second.turnX) < CORRIDOR_REACH &&
    rangesOverlap(
        first.route.source.y,
        first.route.target.y,
        second.route.source.y,
        second.route.target.y
    );

/** Tracks grouped when a chain of neighbours joins them, in link order. */
const corridorsOf = (tracks: Track[]): Track[][] => {
    const corridorOf = tracks.map((_, track) => track);
    const corridorOfTrack = (track: number): number =>
        corridorOf[track] === track
            ? track
            : (corridorOf[track] = corridorOfTrack(corridorOf[track]));

    tracks.forEach((track, index) => {
        for (let other = index + 1; other < tracks.length; other++) {
            if (runAlongEachOther(track, tracks[other])) {
                corridorOf[corridorOfTrack(other)] = corridorOfTrack(index);
            }
        }
    });

    const corridors = new Map<number, Track[]>();
    tracks.forEach((track, index) => {
        const corridor = corridorOfTrack(index);
        corridors.set(corridor, [...(corridors.get(corridor) ?? []), track]);
    });
    return [...corridors.values()];
};

/** The room all the links of a corridor can use, undefined if there is none. */
const sharedRoomOf = (
    corridor: Track[]
): { from: number; to: number } | undefined => {
    const from = Math.max(...corridor.map((track) => track.freeFrom));
    const to = Math.min(...corridor.map((track) => track.freeTo));
    return from < to ? { from, to } : undefined;
};

/**
 * The lanes of a corridor, from left to right. Between two columns they are
 * centered; along a single table they start where a lone loop turns, so that
 * a link alone in its corridor is drawn as before.
 */
const laneXs = (
    corridor: Track[],
    room: { from: number; to: number }
): number[] => {
    const lastLane = corridor.length - 1;
    const turnXs = corridor.map((track) => track.turnX);
    const isOpenOnLeft = room.from === -Infinity;
    const isOpenOnRight = room.to === Infinity;
    const step =
        isOpenOnLeft || isOpenOnRight
            ? LANE_STEP
            : Math.min(LANE_STEP, (room.to - room.from) / lastLane);
    const firstLaneX = isOpenOnLeft
        ? Math.min(...turnXs) - lastLane * step
        : isOpenOnRight
          ? Math.max(...turnXs)
          : (room.from + room.to - lastLane * step) / 2;

    return corridor.map((_, lane) => firstLaneX + lane * step);
};

const drawOnLane = (track: Track, laneX: number): DrawnRoute =>
    drawRoute(track.link, pathOf(track.route, laneX));

const tangleBetween = (first: DrawnRoute, second: DrawnRoute): number =>
    countCrossings(first, second) +
    (areDrawnOnEachOther(first, second) ? 1 : 0);

/**
 * What each pair of links costs when the first one takes a lane on the left
 * of the second one. Only their order matters, not the lanes themselves, so
 * every link is drawn once on the first lane and once on the last one.
 */
const tanglesInOrder = (corridor: Track[], laneXs: number[]): number[][] => {
    const onFirstLane = corridor.map((track) => drawOnLane(track, laneXs[0]));
    const onLastLane = corridor.map((track) =>
        drawOnLane(track, laneXs[laneXs.length - 1])
    );

    return onFirstLane.map((left) =>
        onLastLane.map((right) => tangleBetween(left, right))
    );
};

/**
 * Orders the links of a corridor from left to right: each one is inserted
 * where it crosses the ones already placed the least.
 */
const orderedByLane = (corridor: Track[], laneXs: number[]): Track[] => {
    const tangles = tanglesInOrder(corridor, laneXs);
    const order = corridor.reduce<number[]>((ordered, _, track) => {
        const tangleAt = (lane: number) =>
            ordered.reduce(
                (total, other, otherLane) =>
                    total +
                    (otherLane < lane
                        ? tangles[other][track]
                        : tangles[track][other]),
                0
            );
        const tangleOfLanes = [...ordered, track].map((_, lane) =>
            tangleAt(lane)
        );
        const bestLane = tangleOfLanes.indexOf(Math.min(...tangleOfLanes));

        return [
            ...ordered.slice(0, bestLane),
            track,
            ...ordered.slice(bestLane),
        ];
    }, []);

    return order.map((track) => corridor[track]);
};

/** The links of one corridor from left to right, and the lanes they take. */
export interface Corridor {
    links: LayoutLink[];
    laneXs: number[];
}

const corridorsOfRoutes = (
    links: LayoutLink[],
    routes: Route[]
): Corridor[] => {
    const tracks = links.flatMap(
        (link, index) => trackOf(link, routes[index]) ?? []
    );

    return corridorsOf(tracks).flatMap((corridor) => {
        const room = corridor.length > 1 ? sharedRoomOf(corridor) : undefined;
        if (!room) {
            return [];
        }

        const xs = laneXs(corridor, room);
        return {
            links: orderedByLane(corridor, xs).map((track) => track.link),
            laneXs: xs,
        };
    });
};

const laneOfEachLink = (corridors: Corridor[]): Map<LayoutLink, number> =>
    new Map(
        corridors.flatMap((corridor) =>
            corridor.links.map(
                (link, lane) => [link, corridor.laneXs[lane]] as const
            )
        )
    );

/**
 * The crossings a link cannot avoid, whatever lanes are given: with a link
 * of its corridor, the better of the two orders; with any other link, the
 * crossings of the two lines as they are.
 */
const unavoidableTangle = (track: Track, others: Track[]): number =>
    others.reduce((total, other) => {
        const pair = [track, other];
        const room = runAlongEachOther(track, other)
            ? sharedRoomOf(pair)
            : undefined;
        if (!room) {
            return total + tangleBetween(track.alone, other.alone);
        }

        const tangles = tanglesInOrder(pair, laneXs(pair, room));
        return total + Math.min(tangles[0][1], tangles[1][0]);
    }, 0);

/**
 * A loop links two tables of one column and can run along either side of
 * it. The canvas picks the left; the loop goes to the other side when it
 * would cross fewer links there, never for an equal result.
 */
const withLoopsOnTheirBestSide = (
    links: LayoutLink[],
    boxes: Box[],
    defaultRoutes: Route[],
    stub: number
): Route[] => {
    const routes = [...defaultRoutes];
    const tracks = links.map((link, index) => trackOf(link, routes[index]));

    links.forEach((link, index) => {
        const track = tracks[index];
        if (!track || !isLoop(track.route)) {
            return;
        }

        const others = tracks.filter(
            (other): other is Track => other !== undefined && other !== track
        );
        const tangle = unavoidableTangle(track, others);
        const otherSide = trackOf(
            link,
            loopOnOtherSide(track.route, link, boxes, stub)
        );
        const isBetterOnOtherSide =
            tangle > 0 &&
            otherSide !== undefined &&
            unavoidableTangle(otherSide, others) < tangle;

        if (isBetterOnOtherSide) {
            routes[index] = otherSide.route;
            tracks[index] = otherSide;
        }
    });

    return routes;
};

/** A link, the way the canvas routes it and the line that comes out of it. */
export interface RoutedLink {
    link: LayoutLink;
    route: Route;
    /** The side of its tables a loop runs along, when not the usual one. */
    loopSide?: Side;
    /** Where its vertical part moves to, when it shares its corridor. */
    laneX?: number;
    drawn: DrawnRoute;
}

export const routedLinks = (
    boxes: Box[],
    links: LayoutLink[],
    stub: number = DEFAULT_ROUTE_STUB
): RoutedLink[] => {
    const defaultRoutes = links.map((link) => routeOf(link, boxes, stub));
    const routes = withLoopsOnTheirBestSide(links, boxes, defaultRoutes, stub);
    const laneOf = laneOfEachLink(corridorsOfRoutes(links, routes));

    return links.map((link, index) => {
        const route = routes[index];
        const laneX = laneOf.get(link);
        return {
            link,
            route,
            loopSide:
                route === defaultRoutes[index] ? undefined : route.source.side,
            laneX,
            drawn: drawRoute(link, pathOf(route, laneX, stub)),
        };
    });
};

/** The corridors where several links run, the only ones that need lanes. */
export const laneCorridors = (
    boxes: Box[],
    links: LayoutLink[],
    stub: number = DEFAULT_ROUTE_STUB
): Corridor[] =>
    corridorsOfRoutes(
        links,
        withLoopsOnTheirBestSide(
            links,
            boxes,
            links.map((link) => routeOf(link, boxes, stub)),
            stub
        )
    );

/**
 * How far the vertical part of each link moves sideways so that the links of
 * one corridor are not drawn on top of each other. A link alone in its
 * corridor has no offset: it is drawn as before.
 */
export const laneOffsets = (
    boxes: Box[],
    links: LayoutLink[],
    stub: number = DEFAULT_ROUTE_STUB
): Map<string, number> =>
    new Map(
        routedLinks(boxes, links, stub).flatMap(({ link, route, laneX }) =>
            laneX === undefined || route.turnX === undefined
                ? []
                : [[link.id, laneX - route.turnX] as const]
        )
    );

/** The lines as the canvas draws them, each one on its lane. */
export const drawnRoutes = (boxes: Box[], links: LayoutLink[]): DrawnRoute[] =>
    routedLinks(boxes, links).map(({ drawn }) => drawn);

/**
 * What getSmoothStepPath needs to draw a link on its lane: the place of the
 * vertical part, and a stub that ends on it. The lane is counted from the
 * sides of the tables, as in the layout; the handles of an edge sit a few
 * pixels off, by a distance that depends on the side.
 */
export const laneOnCanvas = ({
    sourceSideX,
    targetSideX,
    sourceHandleX,
    targetHandleX,
    sourceSide,
    targetSide,
    stub,
    laneOffset,
}: {
    sourceSideX: number;
    targetSideX: number;
    sourceHandleX: number;
    targetHandleX: number;
    sourceSide: Side;
    targetSide: Side;
    stub: number;
    laneOffset: number;
}): { turnX: number; offset: number } => {
    if (sourceSide === targetSide) {
        const outermost = sourceSide === LEFT ? Math.min : Math.max;
        const turnX =
            outermost(sourceSideX, targetSideX) +
            sourceSide * Math.max(LANE_MARGIN, stub + sourceSide * laneOffset);
        return {
            turnX,
            offset: Math.abs(turnX - outermost(sourceHandleX, targetHandleX)),
        };
    }

    const turnX = (sourceSideX + targetSideX) / 2 + laneOffset;
    return {
        turnX,
        offset: Math.min(
            stub,
            Math.abs(turnX - sourceHandleX),
            Math.abs(targetHandleX - turnX)
        ),
    };
};
