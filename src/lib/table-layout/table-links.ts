import type { DBField } from '@/lib/domain/db-field';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import {
    calcTableHeight,
    getTableDimensions,
    TABLE_MINIMIZED_FIELDS,
    type DBTable,
} from '@/lib/domain/db-table';
import { bridgesBetween } from './relationship-bridges';
import { routedLinks } from './relationship-lanes';
import {
    LEFT,
    type Box,
    type LayoutLink,
    type Point,
} from './relationship-route';

export const boxOf = (table: DBTable): Box => ({
    x: table.x,
    y: table.y,
    ...getTableDimensions(table),
});

/**
 * The rows a table shows, as table-node.tsx picks them: a folded table keeps
 * its primary key and its linked fields first.
 */
const visibleFields = (
    table: DBTable,
    linkedFieldIds: Set<string>
): DBField[] => {
    if (table.expanded || table.fields.length <= TABLE_MINIMIZED_FIELDS) {
        return table.fields;
    }

    const isAlwaysShown = (field: DBField) =>
        linkedFieldIds.has(field.id) || !!field.primaryKey;
    const alwaysShown = table.fields
        .filter(isAlwaysShown)
        .slice(0, TABLE_MINIMIZED_FIELDS);
    const others = table.fields
        .filter((field) => !isAlwaysShown(field))
        .slice(0, TABLE_MINIMIZED_FIELDS - alwaysShown.length);
    const shown = new Set([...alwaysShown, ...others]);

    return table.fields.filter((field) => shown.has(field));
};

/**
 * calcTableHeight is the only code that knows the height of a header and of
 * a row: both are read from the height of a table with no row and one row.
 */
const fieldAnchorY = (
    table: DBTable,
    fieldId: string,
    linkedFieldIds: Set<string>
): number => {
    const heightWithRows = (rowCount: number) =>
        calcTableHeight({ ...table, fields: table.fields.slice(0, rowCount) });
    const headerHeight = heightWithRows(0);
    const rowHeight = heightWithRows(1) - headerHeight;
    const row = visibleFields(table, linkedFieldIds).findIndex(
        (field) => field.id === fieldId
    );

    return row < 0
        ? calcTableHeight(table)
        : headerHeight + (row + 1 / 2) * rowHeight;
};

/** The relationships between the given tables, a table's own loops left out. */
export const linksBetween = (
    tables: DBTable[],
    relationships: DBRelationship[]
): LayoutLink[] => {
    const indexById = new Map(tables.map((table, index) => [table.id, index]));
    const linkedFieldIds = new Set(
        relationships.flatMap((relationship) => [
            relationship.sourceFieldId,
            relationship.targetFieldId,
        ])
    );

    return relationships.flatMap((relationship) => {
        const source = indexById.get(relationship.sourceTableId);
        const target = indexById.get(relationship.targetTableId);
        if (source === undefined || target === undefined || source === target) {
            return [];
        }

        return {
            id: relationship.id,
            source,
            target,
            sourceAnchorY: fieldAnchorY(
                tables[source],
                relationship.sourceFieldId,
                linkedFieldIds
            ),
            targetAnchorY: fieldAnchorY(
                tables[target],
                relationship.targetFieldId,
                linkedFieldIds
            ),
        };
    });
};

/** What the canvas needs to draw a relationship among the others. */
export interface RelationshipDrawing {
    /** The side of its tables a loop runs along, when not the usual one. */
    loopSide?: 'left' | 'right';
    /** How far its vertical part moves sideways, see laneOffsets. */
    laneOffset?: number;
    /** Where it jumps over another relationship. */
    bridges: Point[];
}

/**
 * The lane and the bridges of each relationship drawn between the given
 * tables. A relationship drawn as the canvas does on its own has no entry.
 *
 * A link that is jumped over gets a lane even when it is alone in its
 * corridor: left to itself the canvas turns it a few pixels off, its handles
 * are not exactly on the sides of the tables, and the bridge would miss it.
 */
export const relationshipDrawings = ({
    tables,
    relationships,
    stub,
}: {
    tables: DBTable[];
    relationships: DBRelationship[];
    stub: number;
}): Map<string, RelationshipDrawing> => {
    const routed = routedLinks(
        tables.map(boxOf),
        linksBetween(tables, relationships),
        stub
    );
    const bridges = bridgesBetween(routed.map(({ drawn }) => drawn));
    const jumpedOver = new Set(bridges.map(({ under }) => under.link));

    return new Map(
        routed.flatMap(({ link, route, loopSide, laneX }) => {
            const turnX =
                laneX ?? (jumpedOver.has(link) ? route.turnX : undefined);
            const drawing: RelationshipDrawing = {
                loopSide: loopSide && (loopSide === LEFT ? 'left' : 'right'),
                laneOffset:
                    turnX === undefined || route.turnX === undefined
                        ? undefined
                        : turnX - route.turnX,
                bridges: bridges
                    .filter(({ over }) => over.link === link)
                    .map(({ point }) => point),
            };
            const isDrawnAsBefore =
                drawing.loopSide === undefined &&
                drawing.laneOffset === undefined &&
                drawing.bridges.length === 0;

            return isDrawnAsBefore ? [] : [[link.id, drawing] as const];
        })
    );
};
