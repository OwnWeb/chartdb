import { layoutCost } from './layout-cost';
import type { Box, LayoutLink, Size } from './relationship-route';

/** Room between two columns, where the relationship lines turn. */
export const COLUMN_GAP = 160;
export const ROW_GAP = 60;
/** How far a column can slide up or down in one move. */
const COLUMN_SLIDES = [-256, -128, -64, 64, 128, 256];
/**
 * Bounds the search on a large schema: every candidate layout draws its
 * links again, and arranging a diagram should not take more than a second
 * or two, however many groups of linked tables it has.
 */
const MAX_SEARCH_WORK = 400_000;
/**
 * Drawing a layout compares its links two by two. This many comparisons
 * take as long as routing one link.
 */
const LINK_PAIRS_PER_WORK_UNIT = 20;
/** Diagrams are read on landscape screens. */
const SCREEN_ASPECT_RATIO = 16 / 10;
/**
 * How many pixels of line one pixel of height beyond the screen is worth.
 * Without it, stacking every table in two columns looks cheap: few lines
 * cross, and the diagram is a strip nobody can read.
 */
const TALLNESS_COST = 1;
/** Tables moved at random to leave a layout no single move improves. */
const SHAKEN_TABLES = 3;
/** A small schema stops being shaken long before the budget is spent. */
const MAX_SHAKES_WITHOUT_GAIN = 12;

/** What is left of the work a search may do. */
export interface SearchBudget {
    workLeft: number;
}

/**
 * The groups of linked tables of a layout share MAX_SEARCH_WORK, each in
 * proportion to its tables: a full budget per group would freeze the tab on a
 * schema made of many modules, and a budget spent by the first group would
 * stack the others in a single column.
 */
export const searchBudgetFor = (shareOfLayout: number): SearchBudget => ({
    workLeft: Math.round(MAX_SEARCH_WORK * shareOfLayout),
});

/** Tables by index, stacked from top to bottom. */
interface Column {
    tables: number[];
    /** How far the column sits below the axis the columns are centered on. */
    slide: number;
}

/** The columns of a layout, from left to right. */
type Columns = Column[];

const sum = (values: number[]): number =>
    values.reduce((total, value) => total + value, 0);

const columnHeight = (tables: number[], sizes: Size[]): number =>
    sum(tables.map((table) => sizes[table].height)) +
    ROW_GAP * (tables.length - 1);

/**
 * Columns are centered on one axis, where a table faces the middle of its
 * neighbours, then slide up or down when it untangles their links.
 */
const boxesOfColumns = (columns: Columns, sizes: Size[]): Box[] => {
    const boxes: Box[] = [];
    let x = 0;

    for (const { tables, slide } of columns) {
        let y = slide - Math.round(columnHeight(tables, sizes) / 2);
        for (const table of tables) {
            boxes[table] = { x, y, ...sizes[table] };
            y += sizes[table].height + ROW_GAP;
        }
        x +=
            Math.max(...tables.map((table) => sizes[table].width)) + COLUMN_GAP;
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
        .map((column) => ({
            ...column,
            tables: column.tables.filter((other) => other !== table),
        }))
        .filter((column) => column.tables.length > 0);
    const moved: Columns[] = [];

    others.forEach((column, columnIndex) => {
        for (let row = 0; row <= column.tables.length; row++) {
            const tables = insertAt(column.tables, row, table);
            moved.push(
                others.map((other, index) =>
                    index === columnIndex ? { ...column, tables } : other
                )
            );
        }
    });
    for (let columnIndex = 0; columnIndex <= others.length; columnIndex++) {
        moved.push(
            insertAt(others, columnIndex, { tables: [table], slide: 0 })
        );
    }

    return moved;
};

/** The column of a table, slid up or down as a whole. */
const columnsWithColumnSlid = (columns: Columns, table: number): Columns[] =>
    COLUMN_SLIDES.map((slide) =>
        columns.map((column) =>
            column.tables.includes(table)
                ? { ...column, slide: column.slide + slide }
                : column
        )
    );

/**
 * How much taller a layout is than a landscape screen showing its whole
 * width: what makes the reader zoom out or scroll.
 */
const heightBeyondScreen = (boxes: Box[]): number => {
    const width =
        Math.max(...boxes.map((box) => box.x + box.width)) -
        Math.min(...boxes.map((box) => box.x));
    const height =
        Math.max(...boxes.map((box) => box.y + box.height)) -
        Math.min(...boxes.map((box) => box.y));
    return Math.max(0, height - width / SCREEN_ASPECT_RATIO);
};

const arrangementCost = (
    columns: Columns,
    sizes: Size[],
    links: LayoutLink[],
    budget?: SearchBudget
): number => {
    const boxes = boxesOfColumns(columns, sizes);
    const drawnLinks = links.filter(
        (link) => boxes[link.source] && boxes[link.target]
    );
    if (budget) {
        budget.workLeft -=
            drawnLinks.length +
            drawnLinks.length ** 2 / LINK_PAIRS_PER_WORK_UNIT;
    }
    return (
        layoutCost(boxes, drawnLinks) +
        heightBeyondScreen(boxes.filter(Boolean)) * TALLNESS_COST
    );
};

interface Arrangement {
    columns: Columns;
    cost: number;
}

const cheapest = (arrangements: Arrangement[]): Arrangement =>
    arrangements.reduce((best, candidate) =>
        candidate.cost < best.cost ? candidate : best
    );

const cheapestColumns = (
    candidates: Columns[],
    sizes: Size[],
    links: LayoutLink[],
    budget: SearchBudget
): Arrangement =>
    cheapest(
        candidates.map((columns) => ({
            columns,
            cost: arrangementCost(columns, sizes, links, budget),
        }))
    );

/**
 * A place found without drawing anything: the shorter of the columns next to
 * a table it is linked to, where the link stays clear of the other tables.
 */
const withTableNextToLinkedOne = (
    columns: Columns,
    table: number,
    sizes: Size[],
    links: LayoutLink[]
): Columns => {
    const linked = linkedTables(sizes.length, links)[table];
    const linkedColumn = columns.findIndex((column) =>
        column.tables.some((other) => linked.includes(other))
    );
    const nearbyColumns = columns
        .map((_, index) => index)
        .filter(
            (index) => linkedColumn < 0 || Math.abs(index - linkedColumn) === 1
        );
    const shortest = nearbyColumns.reduce(
        (best, index) =>
            columnHeight(columns[index].tables, sizes) <
            columnHeight(columns[best].tables, sizes)
                ? index
                : best,
        nearbyColumns[0] ?? 0
    );

    return columns.map((column, index) =>
        index === shortest
            ? { ...column, tables: [...column.tables, table] }
            : column
    );
};

/**
 * Adds the tables one by one, each at the place that costs the least. Once
 * the budget is spent, the tables left go next to a table they are linked to.
 */
const growColumns = (
    order: number[],
    sizes: Size[],
    links: LayoutLink[],
    budget: SearchBudget
): Columns =>
    order.reduce<Columns>(
        (columns, table) =>
            budget.workLeft > 0 || columns.length === 0
                ? cheapestColumns(
                      columnsWithTableMoved(columns, table),
                      sizes,
                      links,
                      budget
                  ).columns
                : withTableNextToLinkedOne(columns, table, sizes, links),
        []
    );

/**
 * Moves one table at a time to the place that lowers the cost most, or
 * slides its column, until no table can be moved for the better. Tables are
 * tried in a fixed order: same input, same layout.
 */
const refineColumns = (
    start: Columns,
    sizes: Size[],
    links: LayoutLink[],
    budget: SearchBudget
): Arrangement => {
    let best = { columns: start, cost: arrangementCost(start, sizes, links) };
    let tablesWithoutGain = 0;

    for (
        let table = 0;
        tablesWithoutGain < sizes.length && budget.workLeft > 0;
        table = (table + 1) % sizes.length
    ) {
        const candidate = cheapestColumns(
            [
                ...columnsWithTableMoved(best.columns, table),
                ...columnsWithColumnSlid(best.columns, table),
            ],
            sizes,
            links,
            budget
        );
        const isGain = candidate.cost < best.cost;

        best = isGain ? candidate : best;
        tablesWithoutGain = isGain ? 0 : tablesWithoutGain + 1;
    }

    return best;
};

/**
 * The search stops on the first layout that no single move improves, and
 * which one it reaches depends on the order the tables came in. Several
 * orders are tried, as long as the budget allows.
 */
const insertionOrders = (
    tableCount: number,
    links: LayoutLink[]
): number[][] => {
    const fileOrder = Array.from({ length: tableCount }, (_, table) => table);
    return [
        tablesFromHub(tableCount, links),
        fileOrder,
        [...fileOrder].reverse(),
    ];
};

const RANDOM_SEED = 1;
const RANDOM_MULTIPLIER = 1103515245;
const RANDOM_INCREMENT = 12345;
const RANDOM_MODULUS = 2 ** 31;

/**
 * Numbers that look random and are the same on every run: the layout of a
 * file must not change from one reading to the next.
 */
const repeatableRandom = (): ((bound: number) => number) => {
    let state = RANDOM_SEED;
    return (bound) => {
        state = (state * RANDOM_MULTIPLIER + RANDOM_INCREMENT) % RANDOM_MODULUS;
        return Math.floor((state / RANDOM_MODULUS) * bound);
    };
};

/** A few tables moved anywhere: a way out of a layout the search is stuck on. */
const shaken = (
    columns: Columns,
    tableCount: number,
    randomBelow: (bound: number) => number
): Columns =>
    Array.from({ length: SHAKEN_TABLES }).reduce<Columns>((shakenColumns) => {
        const moves = columnsWithTableMoved(
            shakenColumns,
            randomBelow(tableCount)
        );
        return moves[randomBelow(moves.length)];
    }, columns);

/**
 * Lays out tables that are all linked together, directly or not. The origin
 * of the returned boxes is arbitrary.
 */
export const arrangeInColumns = (
    sizes: Size[],
    links: LayoutLink[],
    budget: SearchBudget = searchBudgetFor(1)
): Box[] => {
    const improve = (columns: Columns) =>
        refineColumns(columns, sizes, links, budget);
    const starts = insertionOrders(sizes.length, links).flatMap(
        (order, attempt) =>
            attempt === 0 || budget.workLeft > 0
                ? [improve(growColumns(order, sizes, links, budget))]
                : []
    );
    const randomBelow = repeatableRandom();
    let best = cheapest(starts);

    for (
        let shakesWithoutGain = 0;
        shakesWithoutGain < MAX_SHAKES_WITHOUT_GAIN && budget.workLeft > 0;
        shakesWithoutGain++
    ) {
        const shakenOnce = improve(
            shaken(best.columns, sizes.length, randomBelow)
        );
        if (shakenOnce.cost < best.cost) {
            best = shakenOnce;
            shakesWithoutGain = -1;
        }
    }

    return boxesOfColumns(best.columns, sizes);
};
