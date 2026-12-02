import type { Area } from '@/lib/domain/area';
import type { DBCustomType } from '@/lib/domain/db-custom-type';
import { DBCustomTypeKind } from '@/lib/domain/db-custom-type';
import type { Cardinality, DBRelationship } from '@/lib/domain/db-relationship';
import type { Diagram } from '@/lib/domain/diagram';
import type { Note } from '@/lib/domain/note';
import {
    exportSchemaFile,
    LAYOUT_KEYS,
    parseSchemaFile,
    writeLayoutNumber,
    type Metadata,
} from './schema-file-model';
import {
    SchemaFileModelEditor,
    type RefRelation,
} from './schema-file-model-editor';
import { syncTables, type ModelIdMaps } from './schema-file-table-sync';

/** The file content and the diagram it was last read into or written from. */
export interface SchemaFileSnapshot {
    content: string;
    diagram: Diagram;
}

export class StaleDiagramError extends Error {
    constructor() {
        super('The diagram does not come from the schema file snapshot');
    }
}

/**
 * The diff matches tables by ChartDB id. A diagram from another read of the
 * file (a save queued before a reload, another tab) shares none of them, and
 * would be written as if every table had been deleted and recreated: whatever
 * ChartDB does not model would be lost.
 */
const assertComesFromSnapshot = (base: Diagram, diagram: Diagram): void => {
    const baseTableIds = new Set((base.tables ?? []).map((table) => table.id));
    const tables = diagram.tables ?? [];
    const sharesATable = tables.some((table) => baseTableIds.has(table.id));

    if (baseTableIds.size > 0 && tables.length > 0 && !sharesATable) {
        throw new StaleDiagramError();
    }
};

/**
 * Writes the diagram back into the schema file. The file is parsed again and
 * only the differences between the snapshot diagram and the current one are
 * applied, so that everything ChartDB does not model is kept.
 */
export const schemaFileFromDiagram = ({
    base,
    diagram,
}: {
    base: SchemaFileSnapshot;
    diagram: Diagram;
}): string => {
    assertComesFromSnapshot(base.diagram, diagram);
    const editor = new SchemaFileModelEditor(parseSchemaFile(base.content));

    syncEnums(
        editor,
        base.diagram.customTypes ?? [],
        diagram.customTypes ?? []
    );
    const idMaps = syncTables(
        editor,
        base.diagram.tables ?? [],
        diagram.tables ?? []
    );
    syncRelationships(
        editor,
        base.diagram.relationships ?? [],
        diagram.relationships ?? [],
        idMaps
    );
    syncAreas(editor, base.diagram, diagram, idMaps);
    syncStickyNotes(editor, base.diagram.notes ?? [], diagram.notes ?? []);

    return exportSchemaFile(editor.model);
};

const enumTypes = (customTypes: DBCustomType[]) =>
    customTypes.filter((type) => type.kind === DBCustomTypeKind.enum);

const syncEnums = (
    editor: SchemaFileModelEditor,
    baseTypes: DBCustomType[],
    types: DBCustomType[]
): void => {
    const baseEnums = enumTypes(baseTypes);
    const currentEnums = enumTypes(types);

    baseEnums
        .filter(
            (baseEnum) => !currentEnums.some((type) => type.id === baseEnum.id)
        )
        .forEach((baseEnum) => {
            const enumId = editor.findEnumId(baseEnum.name);
            if (enumId !== undefined) {
                editor.removeEnum(enumId);
            }
        });

    currentEnums.forEach((type) => {
        const baseEnum = baseEnums.find(
            (candidate) => candidate.id === type.id
        );
        const isUnchanged =
            baseEnum &&
            baseEnum.name === type.name &&
            (baseEnum.values ?? []).join(',') === (type.values ?? []).join(',');
        if (isUnchanged) {
            return;
        }

        const enumId =
            (baseEnum && editor.findEnumId(baseEnum.name)) ??
            editor.addEnum(type.name);
        editor.model.enums[enumId].name = type.name;
        editor.setEnumValues(enumId, type.values ?? []);
    });
};

const relationOf = (cardinality: Cardinality | undefined): RefRelation =>
    cardinality === 'many' ? '*' : '1';

const endpointFieldIds = (
    relationship: DBRelationship,
    { fieldIds }: ModelIdMaps
): number[] | undefined => {
    const sourceId = fieldIds.get(relationship.sourceFieldId);
    const targetId = fieldIds.get(relationship.targetFieldId);
    return sourceId === undefined || targetId === undefined
        ? undefined
        : [sourceId, targetId];
};

const relationsByField = (
    relationship: DBRelationship,
    [sourceId, targetId]: number[]
) =>
    new Map<number, RefRelation>([
        [sourceId, relationOf(relationship.sourceCardinality)],
        [targetId, relationOf(relationship.targetCardinality)],
    ]);

/**
 * A relationship whose ends changed is written as a new Ref. A relationship
 * created in the UI gets no name: ChartDB names every relationship after its
 * columns, which would add noise to the file.
 */
const syncRelationships = (
    editor: SchemaFileModelEditor,
    baseRelationships: DBRelationship[],
    relationships: DBRelationship[],
    idMaps: ModelIdMaps
): void => {
    baseRelationships.forEach((baseRelationship) => {
        const relationship = relationships.find(
            (candidate) => candidate.id === baseRelationship.id
        );
        const baseFieldIds = endpointFieldIds(baseRelationship, idMaps);
        const refId = baseFieldIds && editor.findRefId(baseFieldIds);
        if (refId === undefined || !baseFieldIds) {
            return;
        }

        const fieldIds = relationship && endpointFieldIds(relationship, idMaps);
        if (!relationship || !fieldIds || !sameEnds(baseFieldIds, fieldIds)) {
            editor.removeRef(refId);
            return;
        }

        editor.setRefRelations(refId, relationsByField(relationship, fieldIds));
        if (relationship.name !== baseRelationship.name) {
            editor.model.refs[refId].name = relationship.name || null;
        }
    });

    relationships.forEach((relationship) => {
        const fieldIds = endpointFieldIds(relationship, idMaps);
        if (!fieldIds || editor.findRefId(fieldIds) !== undefined) {
            return;
        }

        const baseRelationship = baseRelationships.find(
            (candidate) => candidate.id === relationship.id
        );
        const relations = relationsByField(relationship, fieldIds);
        editor.addRef(
            baseRelationship?.name ?? null,
            fieldIds.map((fieldId) => ({
                fieldId,
                relation: relations.get(fieldId) as RefRelation,
            }))
        );
    });
};

const sameEnds = (left: number[], right: number[]) =>
    left.length === right.length &&
    left.every((fieldId) => right.includes(fieldId));

const uniqueGroupName = (
    editor: SchemaFileModelEditor,
    name: string,
    groupId: number | undefined
): string => {
    const isTaken = (candidate: string) => {
        const takenBy = editor.findTableGroupId(candidate);
        return takenBy !== undefined && takenBy !== groupId;
    };

    let candidate = name;
    for (let suffix = 2; isTaken(candidate); suffix++) {
        candidate = `${name} ${suffix}`;
    }
    return candidate;
};

const writeGeometry = (
    target: { metadata?: unknown },
    shape: Pick<Area, 'x' | 'y' | 'width' | 'height'>
): void => {
    const metadata = (target.metadata ?? {}) as Metadata;
    writeLayoutNumber(metadata, LAYOUT_KEYS.x, shape.x);
    writeLayoutNumber(metadata, LAYOUT_KEYS.y, shape.y);
    writeLayoutNumber(metadata, LAYOUT_KEYS.width, shape.width);
    writeLayoutNumber(metadata, LAYOUT_KEYS.height, shape.height);
    target.metadata = metadata;
};

/**
 * Areas are written as table groups. A table changes group only when the user
 * moved it or edited one of its areas: the canvas also reassigns tables to
 * areas by geometry on its own, which would otherwise rewrite the groups of a
 * file just opened.
 */
const syncAreas = (
    editor: SchemaFileModelEditor,
    baseDiagram: Diagram,
    diagram: Diagram,
    { tableIds }: ModelIdMaps
): void => {
    const baseAreas = baseDiagram.areas ?? [];
    const areas = diagram.areas ?? [];

    baseAreas
        .filter((baseArea) => !areas.some((area) => area.id === baseArea.id))
        .forEach((baseArea) => {
            const groupId = editor.findTableGroupId(baseArea.name);
            if (groupId !== undefined) {
                editor.removeTableGroup(groupId);
            }
        });

    const groupIdsByArea = new Map(
        areas.map((area) => [
            area.id,
            resolveTableGroup(editor, baseAreas, area),
        ])
    );

    const editedAreaIds = editedAreas(baseAreas, areas);
    const baseTables = baseDiagram.tables ?? [];
    const isAreaEdited = (areaId: string | null | undefined) =>
        !!areaId && editedAreaIds.has(areaId);

    (diagram.tables ?? [])
        .filter((table) => {
            const baseTable = baseTables.find(
                (candidate) => candidate.id === table.id
            );
            return (
                !baseTable ||
                baseTable.x !== table.x ||
                baseTable.y !== table.y ||
                isAreaEdited(table.parentAreaId) ||
                isAreaEdited(baseTable.parentAreaId)
            );
        })
        .forEach((table) => {
            const tableId = tableIds.get(table.id);
            if (tableId === undefined) {
                return;
            }

            const groupId = table.parentAreaId
                ? groupIdsByArea.get(table.parentAreaId)
                : undefined;
            editor.setTableGroup(tableId, groupId ?? null);
        });
};

/** Areas created, removed, moved or resized since the snapshot. */
const editedAreas = (baseAreas: Area[], areas: Area[]): Set<string> => {
    const sameShape = (left: Area, right: Area) =>
        left.x === right.x &&
        left.y === right.y &&
        left.width === right.width &&
        left.height === right.height;
    const removed = baseAreas.filter(
        (baseArea) => !areas.some((area) => area.id === baseArea.id)
    );
    const createdOrReshaped = areas.filter((area) => {
        const baseArea = baseAreas.find(
            (candidate) => candidate.id === area.id
        );
        return !baseArea || !sameShape(baseArea, area);
    });

    return new Set([...removed, ...createdOrReshaped].map((area) => area.id));
};

const resolveTableGroup = (
    editor: SchemaFileModelEditor,
    baseAreas: Area[],
    area: Area
): number => {
    const baseArea = baseAreas.find((candidate) => candidate.id === area.id);
    const existingId = baseArea
        ? editor.findTableGroupId(baseArea.name)
        : undefined;
    const groupId =
        existingId ??
        editor.addTableGroup(uniqueGroupName(editor, area.name, undefined));
    const group = editor.model.tableGroups[groupId];

    group.name = uniqueGroupName(editor, area.name, groupId);
    group.color = area.color as typeof group.color;
    writeGeometry(group, area);
    return groupId;
};

const STICKY_NOTE_PREFIX = 'note_';

const stickyNoteName = (noteId: string) =>
    `${STICKY_NOTE_PREFIX}${noteId.replace(/\W/g, '_')}`;

/**
 * Notes read from the file keep their DBML name as ChartDB id. Notes created
 * in the UI are named after their ChartDB id.
 */
const findStickyNote = (editor: SchemaFileModelEditor, noteId: string) =>
    editor.findStickyNoteId(noteId) ??
    editor.findStickyNoteId(stickyNoteName(noteId));

const syncStickyNotes = (
    editor: SchemaFileModelEditor,
    baseNotes: Note[],
    notes: Note[]
): void => {
    baseNotes
        .filter((baseNote) => !notes.some((note) => note.id === baseNote.id))
        .forEach((baseNote) => {
            const noteId = findStickyNote(editor, baseNote.id);
            if (noteId !== undefined) {
                editor.removeStickyNote(noteId);
            }
        });

    notes.forEach((note) => {
        const noteId =
            findStickyNote(editor, note.id) ??
            editor.addStickyNote(stickyNoteName(note.id));
        const stickyNote = editor.model.notes[noteId];

        stickyNote.content = note.content;
        stickyNote.color = note.color as typeof stickyNote.color;
        writeGeometry(stickyNote, note);
    });
};
