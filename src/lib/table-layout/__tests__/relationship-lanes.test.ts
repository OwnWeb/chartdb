import { describe, expect, it } from 'vitest';
import { layoutQuality } from '../layout-cost';
import {
    drawnRoutes,
    laneCorridors,
    laneOffsets,
    laneOnCanvas,
    LANE_STEP,
    routedLinks,
} from '../relationship-lanes';
import { LEFT, RIGHT, type Box, type LayoutLink } from '../relationship-route';

const TABLE_WIDTH = 200;
const COLUMN_X = [0, 400, 800];

const box = (column: number, y: number, height = 200): Box => ({
    x: COLUMN_X[column],
    y,
    width: TABLE_WIDTH,
    height,
});

const link = (
    source: number,
    sourceAnchorY: number,
    target: number,
    targetAnchorY: number
): LayoutLink => ({
    id: `${source}.${sourceAnchorY}>${target}.${targetAnchorY}`,
    source,
    target,
    sourceAnchorY,
    targetAnchorY,
});

/** The x of the vertical part of each line, in link order. */
const turnXs = (boxes: Box[], links: LayoutLink[]): number[] =>
    drawnRoutes(boxes, links).map((route) => route.segments[1][0].x);

describe('giving each relationship of a corridor its own lane', () => {
    it('should not move a relationship that is alone in its corridor', () => {
        // Setup
        const boxes = [box(0, 0), box(1, 300)];
        const links = [link(0, 50, 1, 50)];

        // Act
        const offsets = laneOffsets(boxes, links);

        // Assert
        expect(offsets.size).toBe(0);
        expect(turnXs(boxes, links)).toEqual([300]);
    });

    it('should not move two relationships whose vertical parts are apart', () => {
        // Setup
        const boxes = [box(0, 0), box(1, 0), box(0, 1000), box(1, 1300)];
        const links = [link(0, 50, 1, 150), link(2, 50, 3, 50)];

        // Act
        const offsets = laneOffsets(boxes, links);

        // Assert
        expect(offsets.size).toBe(0);
    });

    it('should space the lanes of a corridor by a constant step around its middle', () => {
        // Setup
        const boxes = [box(0, 0), box(0, 300), box(0, 600), box(1, 300)];
        const links = [
            link(0, 50, 3, 150),
            link(1, 50, 3, 80),
            link(2, 50, 3, 110),
        ];

        // Act
        const xs = turnXs(boxes, links).sort((first, second) => first - second);

        // Assert
        expect(xs).toEqual([300 - LANE_STEP, 300, 300 + LANE_STEP]);
    });

    it('should draw no relationship on top of another one', () => {
        // Setup
        const boxes = [box(0, 0), box(0, 300), box(0, 600), box(1, 300)];
        const links = [
            link(0, 50, 3, 50),
            link(1, 50, 3, 50),
            link(2, 50, 3, 50),
            link(1, 150, 3, 150),
        ];

        // Act
        const quality = layoutQuality(boxes, links);

        // Assert
        expect(quality.overlaps).toBe(0);
    });

    it('should order the lanes so that the relationships do not cross', () => {
        // Setup
        const boxes = [box(0, 0, 400), box(1, 600, 400)];
        const inLinkOrder = [
            link(0, 100, 1, 100),
            link(0, 200, 1, 200),
            link(0, 300, 1, 300),
        ];

        // Act
        const quality = layoutQuality(boxes, inLinkOrder);
        const [corridor] = laneCorridors(boxes, inLinkOrder);

        // Assert
        expect(quality.crossings).toBe(0);
        expect(corridor.links).toEqual([...inLinkOrder].reverse());
    });

    it('should keep the loops along a table apart from the links to the next column', () => {
        // Setup
        const boxes = [box(0, 0, 900), box(1, 0, 400), box(1, 500, 400)];
        const links = [
            link(1, 50, 2, 50),
            link(1, 100, 2, 100),
            link(1, 150, 2, 150),
            link(0, 100, 1, 300),
            link(0, 500, 2, 300),
            link(0, 300, 2, 350),
        ];

        // Act
        const quality = layoutQuality(boxes, links);
        const xs = turnXs(boxes, links);

        // Assert
        expect(quality.overlaps).toBe(0);
        expect(new Set(xs).size).toBe(links.length);
    });

    it('should squeeze the lanes rather than run them behind a table', () => {
        // Setup
        const anchors = Array.from({ length: 12 }, (_, row) => 20 + row * 30);
        const boxes = [box(0, 0, 400), box(1, 100, 400)];
        const links = anchors.map((anchorY) => link(0, anchorY, 1, anchorY));

        // Act
        const xs = turnXs(boxes, links);

        // Assert
        expect(new Set(xs).size).toBe(links.length);
        expect(Math.min(...xs)).toBeGreaterThan(boxes[0].x + boxes[0].width);
        expect(Math.max(...xs)).toBeLessThan(boxes[1].x);
    });

    it('should give the same lanes every time', () => {
        // Setup
        const boxes = [box(0, 0), box(0, 300), box(0, 600), box(1, 300)];
        const links = [
            link(0, 50, 3, 150),
            link(1, 50, 3, 80),
            link(2, 50, 3, 110),
        ];

        // Act
        const firstOffsets = laneOffsets(boxes, links);
        const secondOffsets = laneOffsets(boxes, links);

        // Assert
        expect(firstOffsets.size).toBe(links.length);
        expect([...secondOffsets]).toEqual([...firstOffsets]);
    });
});

describe('choosing the side a loop runs along', () => {
    /** Two tables of the middle column, linked by a loop. */
    const COLUMN = [box(1, 0, 400), box(1, 500, 400)];
    const LOOP = link(0, 100, 1, 300);

    const sideOfLoop = (boxes: Box[], links: LayoutLink[]): number =>
        routedLinks(boxes, links).find((routed) => routed.link === LOOP)!.route
            .source.side;

    it('should draw a loop on the left of its tables when nothing is in its way', () => {
        // Act
        const [loop] = routedLinks(COLUMN, [LOOP]);

        // Assert
        expect(loop.route.source.side).toBe(LEFT);
        expect(loop.loopSide).toBeUndefined();
    });

    it('should move a loop to the right when links arrive from the left inside it', () => {
        // Setup
        const boxes = [...COLUMN, box(0, 300, 400)];
        const fromTheLeft = [link(2, 50, 0, 300), link(2, 350, 1, 100)];

        // Act
        const side = sideOfLoop(boxes, [LOOP, ...fromTheLeft]);
        const quality = layoutQuality(boxes, [LOOP, ...fromTheLeft]);

        // Assert
        expect(side).toBe(RIGHT);
        expect(quality.crossings).toBe(0);
    });

    it('should leave a loop on the left when the right is no better', () => {
        // Setup
        const boxes = [...COLUMN, box(0, 300, 400), box(2, 300, 400)];
        const fromBothSides = [
            link(2, 50, 0, 300),
            link(2, 350, 1, 100),
            link(3, 50, 0, 300),
            link(3, 350, 1, 100),
        ];

        // Act
        const side = sideOfLoop(boxes, [LOOP, ...fromBothSides]);

        // Assert
        expect(side).toBe(LEFT);
    });
});

describe('drawing a relationship on its lane on the canvas', () => {
    /** The handles of an edge are a few pixels off the sides of the tables. */
    const HANDLE_GAP = 6;

    it('should move the turn of a link between two columns by its lane offset', () => {
        // Act
        const lane = laneOnCanvas({
            sourceSideX: 200,
            targetSideX: 400,
            sourceHandleX: 200 + HANDLE_GAP,
            targetHandleX: 400,
            sourceSide: RIGHT,
            targetSide: LEFT,
            stub: 35,
            laneOffset: -LANE_STEP,
        });

        // Assert
        expect(lane).toEqual({ turnX: 300 - LANE_STEP, offset: 35 });
    });

    it('should shorten the stub of a link whose lane is close to a table', () => {
        // Act
        const lane = laneOnCanvas({
            sourceSideX: 200,
            targetSideX: 400,
            sourceHandleX: 200 + HANDLE_GAP,
            targetHandleX: 400,
            sourceSide: RIGHT,
            targetSide: LEFT,
            stub: 35,
            laneOffset: 5 * LANE_STEP,
        });

        // Assert
        expect(lane).toEqual({ turnX: 370, offset: 30 });
    });

    it('should turn a loop further away from its table by its lane offset', () => {
        // Act
        const lane = laneOnCanvas({
            sourceSideX: 400,
            targetSideX: 400,
            sourceHandleX: 400 + HANDLE_GAP,
            targetHandleX: 400,
            sourceSide: LEFT,
            targetSide: LEFT,
            stub: 35,
            laneOffset: -LANE_STEP,
        });

        // Assert
        expect(lane).toEqual({
            turnX: 400 - 35 - LANE_STEP,
            offset: 35 + LANE_STEP,
        });
    });
});
