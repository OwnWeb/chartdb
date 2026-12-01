import { LANE_STEP } from './relationship-lanes';
import {
    segmentsCross,
    type DrawnRoute,
    type Point,
    type Segment,
} from './relationship-route';

/** The radius of the arc a line draws to jump over another one. */
export const BRIDGE_RADIUS = 6;
/**
 * The corner radius of an edge that has bridges: small enough for a bridge
 * to fit between its turn and the next lane.
 */
export const BRIDGED_CORNER_RADIUS = LANE_STEP - BRIDGE_RADIUS;
/**
 * How far a bridge can be from the line it is drawn on. The canvas draws a
 * row a few pixels lower than the table height says, 5 when measured: well
 * under half a row, so a bridge cannot land on the line of another field.
 */
const BRIDGE_TOLERANCE = 8;

const isHorizontal = ([start, end]: Segment): boolean => start.y === end.y;

/** A crossing: the line that jumps, the line jumped over, and where. */
export interface Bridge {
    over: DrawnRoute;
    under: DrawnRoute;
    point: Point;
}

/**
 * Where the lines cross. The horizontal one jumps over the vertical one:
 * always the same one, so that a diagram is drawn the same way every time.
 * Two links of one field meet on it without crossing: no bridge there.
 */
export const bridgesBetween = (routes: DrawnRoute[]): Bridge[] =>
    routes.flatMap((over) =>
        routes
            .filter((under) => under !== over)
            .flatMap((under) =>
                over.segments.filter(isHorizontal).flatMap((horizontal) =>
                    under.segments
                        .filter((segment) => segmentsCross(horizontal, segment))
                        .map((vertical) => ({
                            over,
                            under,
                            point: { x: vertical[0].x, y: horizontal[0].y },
                        }))
                )
            )
    );

type PathCommand = { letter: string; values: number[] };

const commandsOf = (path: string): PathCommand[] =>
    [...path.matchAll(/([A-Za-z])([^A-Za-z]*)/g)].map(([, letter, values]) => ({
        letter,
        values: (values.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number),
    }));

const endOf = ({ values }: PathCommand): Point => ({
    x: values[values.length - 2],
    y: values[values.length - 1],
});

const isLineAlong = (command: PathCommand, start: Point, y: number): boolean =>
    command.letter === 'L' && start.y === y && endOf(command).y === y;

/**
 * getSmoothStepPath cuts a straight stretch in several lines: they are put
 * back together, a bridge may sit where one ends and the next one starts.
 */
const withStraightLinesMerged = (commands: PathCommand[]): PathCommand[] =>
    commands.reduce<PathCommand[]>((merged, command) => {
        const previous = merged[merged.length - 1];
        const beforePrevious = merged[merged.length - 2];
        const extendsPrevious =
            beforePrevious !== undefined &&
            command.letter === 'L' &&
            isLineAlong(previous, endOf(beforePrevious), endOf(command).y);

        return extendsPrevious
            ? [...merged.slice(0, -1), command]
            : [...merged, command];
    }, []);

/** The lines jumped over from a horizontal line, in the order it is drawn. */
const jumpsOnLine = (start: Point, end: Point, bridges: Point[]): number[] => {
    const direction = Math.sign(end.x - start.x);
    return bridges
        .filter(
            (bridge) =>
                Math.abs(bridge.y - start.y) <= BRIDGE_TOLERANCE &&
                (bridge.x - start.x) * direction >= BRIDGE_RADIUS &&
                (end.x - bridge.x) * direction >= BRIDGE_RADIUS
        )
        .map((bridge) => bridge.x)
        .sort((first, second) => (first - second) * direction);
};

/**
 * Lines too close to each other for an arc each are jumped over in one go,
 * by a single flatter arc.
 */
const jumpsByArc = (jumps: number[]): number[][] =>
    jumps.reduce<number[][]>((arcs, jump) => {
        const lastArc = arcs[arcs.length - 1];
        const isNextToLastArc =
            lastArc !== undefined &&
            Math.abs(jump - lastArc[lastArc.length - 1]) < 2 * BRIDGE_RADIUS;

        return isNextToLastArc
            ? [...arcs.slice(0, -1), [...lastArc, jump]]
            : [...arcs, [jump]];
    }, []);

const lineWithBridges = (
    start: Point,
    end: Point,
    bridges: Point[]
): string => {
    const direction = Math.sign(end.x - start.x);
    const sweep = direction > 0 ? 1 : 0;
    const arcs = jumpsByArc(jumpsOnLine(start, end, bridges)).map((jumps) => {
        const from = jumps[0] - direction * BRIDGE_RADIUS;
        const to = jumps[jumps.length - 1] + direction * BRIDGE_RADIUS;
        return (
            `L${from} ${start.y}` +
            `A${Math.abs(to - from) / 2} ${BRIDGE_RADIUS} 0 0 ${sweep} ` +
            `${to} ${start.y}`
        );
    });
    return `${arcs.join('')}L${end.x} ${end.y}`;
};

/**
 * Draws a small arc on the horizontal parts of an edge path wherever it jumps
 * over another edge. A bridge that is not on the path any more (its table is
 * being dragged) or that sits in a corner is left out.
 */
export const pathWithBridges = (path: string, bridges: Point[]): string => {
    if (bridges.length === 0) {
        return path;
    }

    const commands = withStraightLinesMerged(commandsOf(path));
    return commands
        .map((command, index) => {
            const start = index > 0 ? endOf(commands[index - 1]) : undefined;
            return start && isLineAlong(command, start, start.y)
                ? lineWithBridges(start, endOf(command), bridges)
                : `${command.letter}${command.values.join(' ')}`;
        })
        .join('');
};
