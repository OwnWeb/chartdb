import {
    layoutCost,
    type Box,
    type LayoutLink,
    type Size,
} from './schema-file-layout-cost';

/** Room between two columns, where the relationship lines turn. */
export const COLUMN_GAP = 160;
export const ROW_GAP = 60;
/**
 * Bounds the search on a large schema: every candidate layout draws all the
 * links again, and the first opening of a file should not take minutes.
 */
const MAX_LINKS_DRAWN_TO_REFINE = 400_000;

/** Tables by index, stacked in columns laid out from left to right. */
type Columns = number[][];

const sum = (values: number[]): number =>
    values.reduce((total, value) => total + value, 0);

const columnHeight = (column: number[], sizes: Size[]): number =>
    sum(column.map((table) => sizes[table].height)) +
    ROW_GAP * (column.length - 1);

/** Columns are centered on one axis: a table faces the middle of its neighbours. */
const boxesOfColumns = (columns: Columns, sizes: Size[]): Box[] => {
    const boxes: Box[] = [];
    let x = 0;

    for (const column of columns) {
        let y = -Math.round(columnHeight(column, sizes) / 2);
        for (const table of column) {
            boxes[table] = { x, y, ...sizes[table] };
            y += sizes[table].height + ROW_GAP;
        }
        x +=
            Math.max(...column.map((table) => sizes[table].width)) + COLUMN_GAP;
    }

    return boxes;
};

const linkedTables = (tableCount: number, links: LayoutLink[]): number[][] => {
    const linked = Array.from({ length: tableCount }, () => new Set<number>());
    for (const { source, target } of links) {
        linked[source].add(target);
        linked[target].add(source);
    }
    return linked.map((tables) => [...tables].sort((a, b) => a - b));
};

/**
 * The most linked table first, then the tables with the most links to the
 * ones already listed: each table is placed knowing most of its neighbours.
 */
const tablesFromHub = (tableCount: number, links: LayoutLink[]): number[] => {
    const linked = linkedTables(tableCount, links);
    const ordered: number[] = [];
    const linksToOrdered = (table: number) =>
        linked[table].filter((neighbour) => ordered.includes(neighbour)).length;
    const remaining = linked.map((_, table) => table);

    while (remaining.length > 0) {
        const next = remaining.reduce((best, table) => {
            const difference =
                linksToOrdered(table) - linksToOrdered(best) ||
                linked[table].length - linked[best].length;
            return difference > 0 ? table : best;
        });
        ordered.push(next);
        remaining.splice(remaining.indexOf(next), 1);
    }

    return ordered;
};

const insertAt = <T>(items: T[], index: number, item: T): T[] => [
    ...items.slice(0, index),
    item,
    ...items.slice(index),
];

/** Every place one table can go: any row of a column, or a column of its own. */
const columnsWithTableMoved = (columns: Columns, table: number): Columns[] => {
    const others = columns
        .map((column) => column.filter((other) => other !== table))
        .filter((column) => column.length > 0);
    const moved: Columns[] = [];

    others.forEach((column, columnIndex) => {
        for (let row = 0; row <= column.length; row++) {
            moved.push(
                others.map((other, index) =>
                    index === columnIndex ? insertAt(column, row, table) : other
                )
            );
        }
    });
    for (let columnIndex = 0; columnIndex <= others.length; columnIndex++) {
        moved.push(insertAt(others, columnIndex, [table]));
    }

    return moved;
};

const arrangementCost = (
    columns: Columns,
    sizes: Size[],
    links: LayoutLink[]
): number => {
    const boxes = boxesOfColumns(columns, sizes);
    const drawnLinks = links.filter(
        (link) => boxes[link.source] && boxes[link.target]
    );
    return layoutCost(boxes, drawnLinks);
};

const cheapest = (
    candidates: Columns[],
    sizes: Size[],
    links: LayoutLink[]
): { columns: Columns; cost: number } =>
    candidates
        .map((columns) => ({
            columns,
            cost: arrangementCost(columns, sizes, links),
        }))
        .reduce((best, candidate) =>
            candidate.cost < best.cost ? candidate : best
        );

/** Adds the tables one by one, each at the place that costs the least. */
const growColumns = (sizes: Size[], links: LayoutLink[]): Columns =>
    tablesFromHub(sizes.length, links).reduce<Columns>(
        (columns, table) =>
            cheapest(columnsWithTableMoved(columns, table), sizes, links)
                .columns,
        []
    );

/**
 * Moves one table at a time to the place that lowers the cost most, until no
 * table can be moved for the better. Tables are tried in a fixed order: same
 * input, same layout.
 */
const refineColumns = (
    start: Columns,
    sizes: Size[],
    links: LayoutLink[]
): Columns => {
    let best = { columns: start, cost: arrangementCost(start, sizes, links) };
    let candidatesLeft = MAX_LINKS_DRAWN_TO_REFINE / links.length;
    let tablesWithoutGain = 0;

    for (
        let table = 0;
        tablesWithoutGain < sizes.length && candidatesLeft > 0;
        table = (table + 1) % sizes.length
    ) {
        const candidates = columnsWithTableMoved(best.columns, table);
        const candidate = cheapest(candidates, sizes, links);
        const isGain = candidate.cost < best.cost;

        best = isGain ? candidate : best;
        tablesWithoutGain = isGain ? 0 : tablesWithoutGain + 1;
        candidatesLeft -= candidates.length;
    }

    return best.columns;
};

/**
 * Lays out tables that are all linked together, directly or not. The origin
 * of the returned boxes is arbitrary.
 */
export const arrangeInColumns = (sizes: Size[], links: LayoutLink[]): Box[] =>
    boxesOfColumns(
        refineColumns(growColumns(sizes, links), sizes, links),
        sizes
    );
