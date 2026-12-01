import { getSmoothStepPath, Position } from '@xyflow/react';
import { describe, expect, it } from 'vitest';
import {
    BRIDGE_RADIUS,
    BRIDGED_CORNER_RADIUS,
    bridgesBetween,
    pathWithBridges,
} from '../relationship-bridges';
import { drawnRoutes } from '../relationship-lanes';
import type { Box, LayoutLink } from '../relationship-route';

const box = (x: number, y: number, height = 200): Box => ({
    x,
    y,
    width: 200,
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

/** An edge from the right of a table at x=0 down to a table at x=300. */
const [EDGE_PATH] = getSmoothStepPath({
    sourceX: 0,
    sourceY: 0,
    targetX: 300,
    targetY: 200,
    sourcePosition: Position.Right,
    targetPosition: Position.Left,
    borderRadius: BRIDGED_CORNER_RADIUS,
    offset: 35,
});

const [BACKWARDS_EDGE_PATH] = getSmoothStepPath({
    sourceX: 300,
    sourceY: 0,
    targetX: 0,
    targetY: 200,
    sourcePosition: Position.Left,
    targetPosition: Position.Right,
    borderRadius: BRIDGED_CORNER_RADIUS,
    offset: 35,
});

const arcsOf = (path: string): string[] => path.match(/A[^A-Z]+/g) ?? [];

describe('finding where relationships cross', () => {
    it('should put a bridge on the horizontal line, where the vertical one passes', () => {
        // Setup
        const boxes = [box(0, 0, 400), box(400, 500, 400)];
        const crossing = [link(0, 300, 1, 100), link(0, 200, 1, 300)];

        // Act
        const routes = drawnRoutes(boxes, crossing);
        const bridges = bridgesBetween(routes);

        // Assert
        expect(bridges).toHaveLength(1);
        const [{ over, under, point }] = bridges;
        const vertical = under.segments[1];
        expect(over).not.toBe(under);
        expect(point.x).toBe(vertical[0].x);
        expect(over.segments.some(([start]) => start.y === point.y)).toBe(true);
    });

    it('should not put a bridge where two relationships reach the same field', () => {
        // Setup
        const boxes = [box(0, 0), box(0, 300), box(400, 150)];
        const toTheSameField = [link(0, 50, 2, 100), link(1, 50, 2, 100)];

        // Act
        const bridges = bridgesBetween(drawnRoutes(boxes, toTheSameField));

        // Assert
        expect(bridges).toEqual([]);
    });
});

describe('drawing the bridges of an edge', () => {
    it('should leave the path of an edge without bridge untouched', () => {
        // Act
        const path = pathWithBridges(EDGE_PATH, []);

        // Assert
        expect(path).toBe(EDGE_PATH);
    });

    it('should draw an arc over the line it crosses', () => {
        // Act
        const path = pathWithBridges(EDGE_PATH, [{ x: 100, y: 0 }]);

        // Assert
        expect(path).toContain(
            `L${100 - BRIDGE_RADIUS} 0A${BRIDGE_RADIUS} ${BRIDGE_RADIUS} 0 0 1 ${100 + BRIDGE_RADIUS} 0`
        );
    });

    it('should draw the arc upwards on an edge that goes from right to left', () => {
        // Act
        const path = pathWithBridges(BACKWARDS_EDGE_PATH, [{ x: 200, y: 0 }]);

        // Assert
        expect(path).toContain(
            `L${200 + BRIDGE_RADIUS} 0A${BRIDGE_RADIUS} ${BRIDGE_RADIUS} 0 0 0 ${200 - BRIDGE_RADIUS} 0`
        );
    });

    it('should draw a bridge where the path was cut in two lines, a pixel off its row', () => {
        // Act
        const path = pathWithBridges(EDGE_PATH, [{ x: 35, y: 1 }]);

        // Assert
        expect(arcsOf(path)).toHaveLength(1);
        expect(path).toContain(`L${35 - BRIDGE_RADIUS} 0A`);
    });

    it('should jump over two lines next to each other in one arc', () => {
        // Act
        const path = pathWithBridges(EDGE_PATH, [
            { x: 100, y: 0 },
            { x: 107, y: 0 },
        ]);

        // Assert
        expect(arcsOf(path)).toHaveLength(1);
        expect(path).toContain(`L${100 - BRIDGE_RADIUS} 0A`);
        expect(path).toContain(` ${107 + BRIDGE_RADIUS} 0L`);
    });

    it('should leave out a bridge that is not on the path or sits in a corner', () => {
        // Act
        const path = pathWithBridges(EDGE_PATH, [
            { x: 100, y: 50 },
            { x: 148, y: 0 },
            { x: 2, y: 0 },
        ]);

        // Assert
        expect(arcsOf(path)).toEqual([]);
    });

    it('should keep the ends and the turns of the edge', () => {
        // Act
        const path = pathWithBridges(EDGE_PATH, [
            { x: 100, y: 0 },
            { x: 250, y: 200 },
        ]);

        // Assert
        expect(arcsOf(path)).toHaveLength(2);
        expect(path.startsWith('M0 0')).toBe(true);
        expect(path.endsWith('L300 200')).toBe(true);
        expect(path.match(/Q/g)).toHaveLength(2);
    });
});
