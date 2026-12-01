import type { DBRelationship } from '@/lib/domain/db-relationship';
import {
    calcTableHeight,
    getTableDimensions,
    type DBTable,
} from '@/lib/domain/db-table';
import {
    arrangeInColumns,
    COLUMN_GAP,
    ROW_GAP,
} from './schema-file-column-layout';
import {
    boxesOverlap,
    type Box,
    type LayoutLink,
    type Point,
    type Size,
} from './schema-file-layout-cost';

const TABLE_GAP: Size = { width: COLUMN_GAP, height: ROW_GAP };
/** Distance between two positions tried around the wanted one. */
const FREE_POSITION_STEP = 20;
const ORIGIN: Point = { x: 0, y: 0 };

/** The boxes placed so far, by table index. */
type PlacedBoxes = (Box | undefined)[];

/**
 * Gives a position to the tables that have none in the schema file: linked
 * tables close to each other, no overlap. Positioned tables never move, the
 * others are placed around them.
 */
export const arrangeUnpositionedTables = ({
    tables,
    relationships,
    isPositioned,
}: {
    tables: DBTable[];
    relationships: DBRelationship[];
    isPositioned: (table: DBTable) => boolean;
}): DBTable[] => {
    const sizes = tables.map(getTableDimensions);
    const links = linksBetween(tables, relationships);
    const placed: PlacedBoxes = tables.map((table, index) =>
        isPositioned(table)
            ? { x: table.x, y: table.y, ...sizes[index] }
            : undefined
    );
    const groups = groupsOfLinkedTables(placed, links);
    const isLinkedToPlaced = (group: number[]) =>
        links.some((link) => linkedPlacedBox(link, group, placed));

    groups
        .filter(isLinkedToPlaced)
        .forEach((group) => placeNearLinkedTables(group, sizes, links, placed));
    groups
        .filter((group) => group.length > 1 && !placed[group[0]])
        .forEach((group) => placeAsColumns(group, sizes, links, placed));
    placeAsGrid(
        groups.flat().filter((table) => !placed[table]),
        sizes,
        placed
    );

    return tables.map((table, index) =>
        isPositioned(table)
            ? table
            : { ...table, x: placed[index]!.x, y: placed[index]!.y }
    );
};

/**
 * calcTableHeight is the only code that knows the height of a header and of
 * a row: the middle of a field is read from the height of shorter tables.
 */
const fieldAnchorY = (table: DBTable, fieldId: string): number => {
    const fieldIndex = Math.max(
        0,
        table.fields.findIndex((field) => field.id === fieldId)
    );
    const heightOfFirstFields = (fieldCount: number) =>
        calcTableHeight({
            ...table,
            fields: table.fields.slice(0, fieldCount),
            expanded: true,
        });

    return Math.min(
        (heightOfFirstFields(fieldIndex) +
            heightOfFirstFields(fieldIndex + 1)) /
            2,
        calcTableHeight(table)
    );
};

const linksBetween = (
    tables: DBTable[],
    relationships: DBRelationship[]
): LayoutLink[] => {
    const indexById = new Map(tables.map((table, index) => [table.id, index]));

    return relationships.flatMap((relationship) => {
        const source = indexById.get(relationship.sourceTableId);
        const target = indexById.get(relationship.targetTableId);
        if (source === undefined || target === undefined || source === target) {
            return [];
        }

        return {
            source,
            target,
            sourceAnchorY: fieldAnchorY(
                tables[source],
                relationship.sourceFieldId
            ),
            targetAnchorY: fieldAnchorY(
                tables[target],
                relationship.targetFieldId
            ),
        };
    });
};

/** Unplaced tables, grouped when a chain of links joins them. */
const groupsOfLinkedTables = (
    placed: PlacedBoxes,
    links: LayoutLink[]
): number[][] => {
    const groupOf = new Map<number, number[]>();
    placed.forEach((box, table) => {
        if (!box) {
            groupOf.set(table, [table]);
        }
    });

    for (const { source, target } of links) {
        const sourceGroup = groupOf.get(source);
        const targetGroup = groupOf.get(target);
        if (!sourceGroup || !targetGroup || sourceGroup === targetGroup) {
            continue;
        }
        sourceGroup.push(...targetGroup);
        targetGroup.forEach((table) => groupOf.set(table, sourceGroup));
    }

    return [...new Set(groupOf.values())].map((group) =>
        group.sort((first, second) => first - second)
    );
};

/** The placed box at the other end of a link of one of the given tables. */
const linkedPlacedBox = (
    link: LayoutLink,
    tables: number[],
    placed: PlacedBoxes
): Box | undefined => {
    if (tables.includes(link.source)) {
        return placed[link.target];
    }
    return tables.includes(link.target) ? placed[link.source] : undefined;
};

const placedBoxes = (placed: PlacedBoxes): Box[] =>
    placed.filter((box): box is Box => box !== undefined);

const boundsOf = (boxes: Box[]): Box => {
    const left = Math.min(...boxes.map((box) => box.x));
    const top = Math.min(...boxes.map((box) => box.y));
    return {
        x: left,
        y: top,
        width: Math.max(...boxes.map((box) => box.x + box.width)) - left,
        height: Math.max(...boxes.map((box) => box.y + box.height)) - top,
    };
};

/** The positions at a given number of steps from the wanted one. */
const positionsAround = (wanted: Point, ring: number): Point[] => {
    const offsets = Array.from(
        { length: 2 * ring + 1 },
        (_, index) => index - ring
    );

    return offsets.flatMap((column) =>
        offsets
            .filter((row) => Math.max(Math.abs(column), Math.abs(row)) === ring)
            .map((row) => ({
                x: wanted.x + column * FREE_POSITION_STEP,
                y: wanted.y + row * FREE_POSITION_STEP,
            }))
    );
};

const distanceBetween = (first: Point, second: Point): number =>
    Math.hypot(first.x - second.x, first.y - second.y);

const nearestFreePosition = (
    wanted: Point,
    size: Size,
    obstacles: Box[]
): Point => {
    const isFree = (position: Point) =>
        !obstacles.some((obstacle) =>
            boxesOverlap({ ...size, ...position }, obstacle, TABLE_GAP)
        );

    for (let ring = 0; ; ring++) {
        const freePositions = positionsAround(wanted, ring).filter(isFree);
        if (freePositions.length > 0) {
            return freePositions.reduce((nearest, position) =>
                distanceBetween(position, wanted) <
                distanceBetween(nearest, wanted)
                    ? position
                    : nearest
            );
        }
    }
};

/** The top left corner that centers a box on the middle of other boxes. */
const positionAmong = (boxes: Box[], size: Size): Point => {
    const middleOf = (centers: number[]) =>
        centers.reduce((total, center) => total + center, 0) / centers.length;

    return {
        x: Math.round(
            middleOf(boxes.map((box) => box.x + box.width / 2)) - size.width / 2
        ),
        y: Math.round(
            middleOf(boxes.map((box) => box.y + box.height / 2)) -
                size.height / 2
        ),
    };
};

/**
 * Tables added to a diagram that is already laid out: each one goes next to
 * the tables it is linked to, the ones with the most placed links first.
 */
const placeNearLinkedTables = (
    group: number[],
    sizes: Size[],
    links: LayoutLink[],
    placed: PlacedBoxes
): void => {
    const linkedBoxes = (table: number) =>
        links.flatMap((link) => linkedPlacedBox(link, [table], placed) ?? []);
    const remaining = [...group];

    while (remaining.length > 0) {
        const table = remaining.reduce((mostLinked, candidate) =>
            linkedBoxes(candidate).length > linkedBoxes(mostLinked).length
                ? candidate
                : mostLinked
        );
        const position = nearestFreePosition(
            positionAmong(linkedBoxes(table), sizes[table]),
            sizes[table],
            placedBoxes(placed)
        );

        placed[table] = { ...sizes[table], ...position };
        remaining.splice(remaining.indexOf(table), 1);
    }
};

/** Moves a block of boxes as a whole to the free place nearest to a point. */
const placeBlock = (
    tables: number[],
    boxes: Box[],
    wanted: Point,
    placed: PlacedBoxes
): void => {
    const bounds = boundsOf(boxes);
    const position = nearestFreePosition(wanted, bounds, placedBoxes(placed));

    tables.forEach((table, index) => {
        placed[table] = {
            ...boxes[index],
            x: boxes[index].x - bounds.x + position.x,
            y: boxes[index].y - bounds.y + position.y,
        };
    });
};

const placeAsColumns = (
    group: number[],
    sizes: Size[],
    links: LayoutLink[],
    placed: PlacedBoxes
): void => {
    const groupLinks = links
        .filter((link) => group.includes(link.source))
        .map((link) => ({
            ...link,
            source: group.indexOf(link.source),
            target: group.indexOf(link.target),
        }));
    const boxes = arrangeInColumns(
        group.map((table) => sizes[table]),
        groupLinks
    );
    const alreadyPlaced = placedBoxes(placed);
    const bounds = alreadyPlaced.length > 0 ? boundsOf(alreadyPlaced) : null;

    placeBlock(
        group,
        boxes,
        bounds
            ? { x: bounds.x + bounds.width + COLUMN_GAP, y: bounds.y }
            : ORIGIN,
        placed
    );
};

/** Tables without any link are packed together in a corner of the diagram. */
const placeAsGrid = (
    tables: number[],
    sizes: Size[],
    placed: PlacedBoxes
): void => {
    if (tables.length === 0) {
        return;
    }

    const columnCount = Math.ceil(Math.sqrt(tables.length));
    const rowHeight = Math.max(...tables.map((table) => sizes[table].height));
    const columnWidth = Math.max(...tables.map((table) => sizes[table].width));
    const boxes = tables.map((table, index) => ({
        x: (index % columnCount) * (columnWidth + COLUMN_GAP),
        y: Math.floor(index / columnCount) * (rowHeight + ROW_GAP),
        ...sizes[table],
    }));
    const alreadyPlaced = placedBoxes(placed);

    placeBlock(
        tables,
        boxes,
        alreadyPlaced.length > 0 ? boundsOf(alreadyPlaced) : ORIGIN,
        placed
    );
};
