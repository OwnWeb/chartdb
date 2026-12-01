import type { NormalizedField } from '@dbml/core';
import { defaultTableColor } from '@/lib/colors';
import type { DBField } from '@/lib/domain/db-field';
import type { DBIndex } from '@/lib/domain/db-index';
import type { DBTable } from '@/lib/domain/db-table';
import {
    LAYOUT_KEYS,
    writeLayoutNumber,
    type Metadata,
} from './schema-file-model';
import type {
    IndexInput,
    SchemaFileModelEditor,
} from './schema-file-model-editor';

/** ChartDB field id to model field id, used to locate relationship ends. */
export type FieldIdMap = Map<string, number>;

/** ChartDB ids to model ids, for the relationships and areas sync. */
export interface ModelIdMaps {
    fieldIds: FieldIdMap;
    tableIds: Map<string, number>;
}

/**
 * Schema attributes are written only when they differ between the snapshot
 * last read from or written to disk and the current diagram: anything the
 * ChartDB model cannot hold (tinyint(1), quoted defaults, unnamed indexes)
 * stays as written in the file until it is edited in the UI.
 */
export const syncTables = (
    editor: SchemaFileModelEditor,
    baseTables: DBTable[],
    tables: DBTable[]
): ModelIdMaps => {
    const fieldIds: FieldIdMap = new Map();
    const tableIds = new Map<string, number>();
    const schemaTables = tables.filter((table) => !table.isView);
    const currentTableIds = new Set(schemaTables.map((table) => table.id));

    baseTables
        .filter((baseTable) => !currentTableIds.has(baseTable.id))
        .forEach((baseTable) => {
            const tableId = editor.findTableId(baseTable.name);
            if (tableId !== undefined) {
                editor.removeTable(tableId);
            }
        });

    schemaTables.forEach((table) => {
        const baseTable = baseTables.find(
            (candidate) => candidate.id === table.id
        );
        const tableId = resolveTable(editor, baseTable, table);
        tableIds.set(table.id, tableId);

        syncTableNote(editor, tableId, baseTable, table);
        syncFields(editor, tableId, baseTable, table, fieldIds);
        syncIndexes(editor, tableId, baseTable, table);
        syncTableLayout(editor, tableId, table);
    });

    return { fieldIds, tableIds };
};

const resolveTable = (
    editor: SchemaFileModelEditor,
    baseTable: DBTable | undefined,
    table: DBTable
): number => {
    const existingId = baseTable
        ? editor.findTableId(baseTable.name)
        : undefined;
    if (existingId === undefined) {
        return editor.addTable(table.name);
    }

    if (baseTable && baseTable.name !== table.name) {
        editor.renameTable(existingId, table.name);
    }
    return existingId;
};

const syncTableNote = (
    editor: SchemaFileModelEditor,
    tableId: number,
    baseTable: DBTable | undefined,
    table: DBTable
): void => {
    if (
        baseTable &&
        (baseTable.comments ?? null) === (table.comments ?? null)
    ) {
        return;
    }

    editor.table(tableId).note = table.comments || null;
};

const syncTableLayout = (
    editor: SchemaFileModelEditor,
    tableId: number,
    table: DBTable
): void => {
    const modelTable = editor.table(tableId);
    const metadata = (modelTable.metadata ?? {}) as Metadata;

    writeLayoutNumber(metadata, LAYOUT_KEYS.x, table.x);
    writeLayoutNumber(metadata, LAYOUT_KEYS.y, table.y);
    writeLayoutNumber(metadata, LAYOUT_KEYS.width, table.width);
    modelTable.metadata = metadata as typeof modelTable.metadata;

    const isDefaultColor =
        table.color === defaultTableColor && !modelTable.headerColor;
    if (!isDefaultColor) {
        modelTable.headerColor = table.color as typeof modelTable.headerColor;
    }
};

const syncFields = (
    editor: SchemaFileModelEditor,
    tableId: number,
    baseTable: DBTable | undefined,
    table: DBTable,
    fieldIds: FieldIdMap
): void => {
    const baseFields = baseTable?.fields ?? [];
    const currentFieldIds = new Set(table.fields.map((field) => field.id));

    baseFields
        .filter((baseField) => !currentFieldIds.has(baseField.id))
        .forEach((baseField) => {
            const fieldId = editor.findFieldId(tableId, baseField.name);
            if (fieldId !== undefined) {
                editor.removeField(fieldId);
            }
        });

    const orderedFieldIds = table.fields.map((field) => {
        const baseField = baseFields.find(
            (candidate) => candidate.id === field.id
        );
        const existingId = baseField
            ? editor.findFieldId(tableId, baseField.name)
            : undefined;
        const fieldId =
            existingId === undefined
                ? editor.addField(tableId, newFieldAttributes(field))
                : existingId;

        if (baseField && existingId !== undefined) {
            updateField(editor, fieldId, baseField, field);
        }
        fieldIds.set(field.id, fieldId);
        return fieldId;
    });

    editor.table(tableId).fieldIds = orderedFieldIds;
};

export const fieldTypeName = (field: DBField): string => {
    const typeName = field.type.name;
    if (field.characterMaximumLength) {
        return `${typeName}(${field.characterMaximumLength})`;
    }
    if (field.precision !== null && field.precision !== undefined) {
        return field.scale !== null && field.scale !== undefined
            ? `${typeName}(${field.precision},${field.scale})`
            : `${typeName}(${field.precision})`;
    }
    return typeName;
};

const NUMBER_PATTERN = /^-?\d+(\.\d+)?$/;
const BOOLEAN_PATTERN = /^(true|false)$/i;
const EXPRESSION_PATTERN = /\(.*\)|^[A-Z_]+$/;

const defaultValue = (
    value: string | null | undefined
): NormalizedField['dbdefault'] => {
    if (value === null || value === undefined || value === '') {
        return undefined;
    }
    if (NUMBER_PATTERN.test(value)) {
        return { type: 'number', value: Number(value) };
    }
    if (BOOLEAN_PATTERN.test(value)) {
        return { type: 'boolean', value: value.toLowerCase() };
    }
    if (EXPRESSION_PATTERN.test(value)) {
        return { type: 'expression', value };
    }
    return { type: 'string', value: value.replace(/^'(.*)'$/s, '$1') };
};

const newFieldAttributes = (field: DBField): Partial<NormalizedField> => ({
    name: field.name,
    type: { schemaName: null, type_name: fieldTypeName(field) },
    pk: field.primaryKey,
    unique: field.primaryKey ? false : field.unique,
    not_null: field.primaryKey ? undefined : !field.nullable || undefined,
    increment: field.increment || undefined,
    dbdefault: defaultValue(field.default),
    note: field.comments || null,
});

const updateField = (
    editor: SchemaFileModelEditor,
    fieldId: number,
    baseField: DBField,
    field: DBField
): void => {
    const modelField = editor.field(fieldId);
    const changed = <K extends keyof DBField>(key: K) =>
        (baseField[key] ?? null) !== (field[key] ?? null);

    if (baseField.name !== field.name) {
        editor.renameField(fieldId, field.name);
    }
    if (fieldTypeName(baseField) !== fieldTypeName(field)) {
        modelField.type = {
            schemaName: null,
            type_name: fieldTypeName(field),
        };
    }
    if (changed('primaryKey')) {
        modelField.pk = field.primaryKey;
    }
    if (changed('unique')) {
        modelField.unique = field.unique;
    }
    if (changed('nullable')) {
        modelField.not_null = !field.nullable;
    }
    if (changed('increment')) {
        modelField.increment = Boolean(field.increment);
    }
    if (changed('default')) {
        modelField.dbdefault = defaultValue(field.default);
    }
    if (changed('comments')) {
        modelField.note = field.comments || null;
    }
};

/**
 * Column names are taken from the current table when the column still exists,
 * because a renamed column has already been renamed in the model.
 */
const indexInput = (
    index: DBIndex,
    table: DBTable,
    fallbackTable: DBTable | undefined
): IndexInput => ({
    name: index.name || null,
    unique: index.unique,
    fieldNames: index.fieldIds.map(
        (fieldId) =>
            (
                table.fields.find((field) => field.id === fieldId) ??
                fallbackTable?.fields.find((field) => field.id === fieldId)
            )?.name ?? ''
    ),
});

const sameIndex = (left: DBIndex, right: DBIndex) =>
    (left.name || null) === (right.name || null) &&
    left.unique === right.unique &&
    left.fieldIds.join(',') === right.fieldIds.join(',');

/**
 * Primary key indexes are derived by ChartDB from the pk columns and are left
 * to the field sync.
 */
const syncIndexes = (
    editor: SchemaFileModelEditor,
    tableId: number,
    baseTable: DBTable | undefined,
    table: DBTable
): void => {
    const editableIndexes = (candidate: DBTable | undefined) =>
        (candidate?.indexes ?? []).filter((index) => !index.isPrimaryKey);
    const baseIndexes = editableIndexes(baseTable);
    const currentIndexes = editableIndexes(table);
    const findCurrent = (baseIndex: DBIndex) =>
        currentIndexes.find((candidate) => candidate.id === baseIndex.id);

    baseIndexes
        .filter((baseIndex) => {
            const index = findCurrent(baseIndex);
            return !index || !sameIndex(baseIndex, index);
        })
        .forEach((baseIndex) => {
            const indexId = editor.findIndexId(
                tableId,
                indexInput(baseIndex, table, baseTable)
            );
            if (indexId !== undefined) {
                editor.removeIndex(indexId);
            }
        });

    currentIndexes
        .filter((index) => {
            const baseIndex = baseIndexes.find(
                (candidate) => candidate.id === index.id
            );
            return !baseIndex || !sameIndex(baseIndex, index);
        })
        .forEach((index) =>
            editor.addIndex(tableId, indexInput(index, table, undefined))
        );
};
