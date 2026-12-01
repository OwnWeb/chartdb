import type {
    NormalizedModel,
    NormalizedRef,
    NormalizedTableGroup,
} from '@dbml/core';
import { importDBMLToDiagram } from '@/lib/dbml/dbml-import/dbml-import';
import { defaultAreaColor } from '@/lib/colors';
import type { Area } from '@/lib/domain/area';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import { getTableDimensions, type DBTable } from '@/lib/domain/db-table';
import type { Diagram } from '@/lib/domain/diagram';
import type { Note } from '@/lib/domain/note';
import { arrangeUnpositionedTables } from '@/lib/table-layout/table-layout';
import { generateId } from '@/lib/utils';
import {
    databaseTypeFromModel,
    LAYOUT_KEYS,
    parseSchemaFile,
    readLayoutNumber,
    SCHEMA_FILE_DIAGRAM_ID,
    schemaOnlyContent,
    type Metadata,
} from './schema-file-model';

const AREA_PADDING = 40;
const DEFAULT_AREA_SIZE = { width: 300, height: 200 };
const DEFAULT_NOTE_SIZE = { width: 200, height: 150 };
const DEFAULT_NOTE_COLOR = '#ffe374';
const DEFAULT_NOTE_SPACING = 40;

export const diagramFromSchemaFile = async ({
    content,
    name,
}: {
    content: string;
    name: string;
}): Promise<Diagram> => {
    const model = parseSchemaFile(content);
    const imported = await importDBMLToDiagram(schemaOnlyContent(model), {
        databaseType: databaseTypeFromModel(model),
    });

    const tables = arrangedOnce(
        content,
        applyTableLayout(imported.tables ?? [], model),
        (tablesToArrange) =>
            arrangeUnpositionedTables({
                tables: tablesToArrange,
                relationships: imported.relationships ?? [],
                isPositioned: (table) => hasPositionInFile(table, model),
            })
    );
    const areas = areasFromTableGroups(model, tables);

    return {
        ...imported,
        id: SCHEMA_FILE_DIAGRAM_ID,
        name,
        tables: assignTablesToAreas(tables, areas, model),
        relationships: applyRefNames(
            imported.relationships ?? [],
            model,
            tables
        ),
        areas: areas.map(({ area }) => area),
        notes: notesFromStickyNotes(model),
    };
};

/** The positions given to the tables of one file content, by table. */
interface Arrangement {
    content: string;
    positions: Map<string, { x: number; y: number }>;
}

let lastArrangement: Arrangement | undefined;

const arrangementKey = (table: DBTable) =>
    `${table.schema ?? ''}.${table.name}`;

/**
 * Arranging tables is a search of a second or two, and the editor reads the
 * same content more than once when it starts. The same content always gets
 * the same layout: the last one is kept and given again.
 */
const arrangedOnce = (
    content: string,
    tables: DBTable[],
    arrange: (tables: DBTable[]) => DBTable[]
): DBTable[] => {
    if (lastArrangement?.content !== content) {
        lastArrangement = {
            content,
            positions: new Map(
                arrange(tables).map((table) => [
                    arrangementKey(table),
                    { x: table.x, y: table.y },
                ])
            ),
        };
    }

    const { positions } = lastArrangement;
    return tables.map((table) => ({
        ...table,
        ...positions.get(arrangementKey(table)),
    }));
};

const findModelTable = (model: NormalizedModel, tableName: string) =>
    Object.values(model.tables).find((table) => table.name === tableName);

const hasPositionInFile = (table: DBTable, model: NormalizedModel): boolean => {
    const metadata = findModelTable(model, table.name)?.metadata as
        | Metadata
        | undefined;
    return (
        readLayoutNumber(metadata, LAYOUT_KEYS.x) !== undefined &&
        readLayoutNumber(metadata, LAYOUT_KEYS.y) !== undefined
    );
};

const applyTableLayout = (
    tables: DBTable[],
    model: NormalizedModel
): DBTable[] =>
    tables.map((table) => {
        const modelTable = findModelTable(model, table.name);
        if (!modelTable) {
            return table;
        }

        const metadata = modelTable.metadata as Metadata;
        return {
            ...table,
            x: readLayoutNumber(metadata, LAYOUT_KEYS.x) ?? table.x,
            y: readLayoutNumber(metadata, LAYOUT_KEYS.y) ?? table.y,
            width: readLayoutNumber(metadata, LAYOUT_KEYS.width) ?? table.width,
            color: modelTable.headerColor ?? table.color,
        };
    });

interface AreaFromGroup {
    area: Area;
    groupId: number;
}

const areasFromTableGroups = (
    model: NormalizedModel,
    tables: DBTable[]
): AreaFromGroup[] =>
    Object.values(model.tableGroups).map((group, order) => ({
        groupId: group.id,
        area: {
            id: generateId(),
            name: group.name,
            color: group.color ?? defaultAreaColor,
            order,
            ...areaGeometry(group, model, tables),
        },
    }));

/**
 * A table group written by hand has no geometry: the area is drawn around
 * its tables.
 */
const areaGeometry = (
    group: NormalizedTableGroup,
    model: NormalizedModel,
    tables: DBTable[]
): Pick<Area, 'x' | 'y' | 'width' | 'height'> => {
    const metadata = group.metadata as Metadata;
    const x = readLayoutNumber(metadata, LAYOUT_KEYS.x);
    const y = readLayoutNumber(metadata, LAYOUT_KEYS.y);
    const width = readLayoutNumber(metadata, LAYOUT_KEYS.width);
    const height = readLayoutNumber(metadata, LAYOUT_KEYS.height);

    if (
        x !== undefined &&
        y !== undefined &&
        width !== undefined &&
        height !== undefined
    ) {
        return { x, y, width, height };
    }

    const memberNames = new Set(
        group.tableIds.map((tableId) => model.tables[tableId].name)
    );
    return boundingBox(tables.filter((table) => memberNames.has(table.name)));
};

const boundingBox = (
    tables: DBTable[]
): Pick<Area, 'x' | 'y' | 'width' | 'height'> => {
    if (tables.length === 0) {
        return { x: 0, y: 0, ...DEFAULT_AREA_SIZE };
    }

    const edges = tables.map((table) => {
        const { width, height } = getTableDimensions(table);
        return {
            left: table.x,
            top: table.y,
            right: table.x + width,
            bottom: table.y + height,
        };
    });
    const left = Math.min(...edges.map((edge) => edge.left)) - AREA_PADDING;
    const top = Math.min(...edges.map((edge) => edge.top)) - AREA_PADDING;
    const right = Math.max(...edges.map((edge) => edge.right)) + AREA_PADDING;
    const bottom = Math.max(...edges.map((edge) => edge.bottom)) + AREA_PADDING;

    return { x: left, y: top, width: right - left, height: bottom - top };
};

const assignTablesToAreas = (
    tables: DBTable[],
    areas: AreaFromGroup[],
    model: NormalizedModel
): DBTable[] =>
    tables.map((table) => {
        const groupId = findModelTable(model, table.name)?.groupId;
        const area = areas.find((candidate) => candidate.groupId === groupId);
        return area ? { ...table, parentAreaId: area.area.id } : table;
    });

const refEndpointKeys = (ref: NormalizedRef, model: NormalizedModel) =>
    ref.endpointIds.map((endpointId) => {
        const endpoint = model.endpoints[endpointId];
        return `${endpoint.tableName}.${endpoint.fieldNames.join(',')}`;
    });

const relationshipEndpointKeys = (
    relationship: DBRelationship,
    tables: DBTable[]
): string[] =>
    [
        [relationship.sourceTableId, relationship.sourceFieldId],
        [relationship.targetTableId, relationship.targetFieldId],
    ].map(([tableId, fieldId]) => {
        const table = tables.find((candidate) => candidate.id === tableId);
        const field = table?.fields.find(
            (candidate) => candidate.id === fieldId
        );
        return `${table?.name}.${field?.name}`;
    });

const sameEndpoints = (left: string[], right: string[]) =>
    left.length === right.length && left.every((key) => right.includes(key));

/**
 * The ChartDB importer names every relationship after its tables and columns.
 * The names written in the file (no_fk_* for relations without a foreign key)
 * are put back.
 */
const applyRefNames = (
    relationships: DBRelationship[],
    model: NormalizedModel,
    tables: DBTable[]
): DBRelationship[] => {
    const namedRefs = Object.values(model.refs).filter((ref) => ref.name);

    return relationships.map((relationship) => {
        const endpoints = relationshipEndpointKeys(relationship, tables);
        const ref = namedRefs.find((candidate) =>
            sameEndpoints(refEndpointKeys(candidate, model), endpoints)
        );
        return ref?.name ? { ...relationship, name: ref.name } : relationship;
    });
};

/** The DBML name of a sticky note is its ChartDB id, see the writer. */
const notesFromStickyNotes = (model: NormalizedModel): Note[] =>
    Object.values(model.notes).map((stickyNote, order) => {
        const metadata = stickyNote.metadata as Metadata;
        return {
            id: stickyNote.name,
            content: stickyNote.content,
            color: stickyNote.color ?? DEFAULT_NOTE_COLOR,
            order,
            x:
                readLayoutNumber(metadata, LAYOUT_KEYS.x) ??
                order * (DEFAULT_NOTE_SIZE.width + DEFAULT_NOTE_SPACING),
            y: readLayoutNumber(metadata, LAYOUT_KEYS.y) ?? 0,
            width:
                readLayoutNumber(metadata, LAYOUT_KEYS.width) ??
                DEFAULT_NOTE_SIZE.width,
            height:
                readLayoutNumber(metadata, LAYOUT_KEYS.height) ??
                DEFAULT_NOTE_SIZE.height,
        };
    });
