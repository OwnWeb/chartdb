import { ModelExporter, Parser } from '@dbml/core';
import type { NormalizedModel } from '@dbml/core';
import { DatabaseType } from '@/lib/domain/database-type';

export const SCHEMA_FILE_DIAGRAM_ID = 'schema_file';

export const LAYOUT_KEYS = {
    x: 'x',
    y: 'y',
    width: 'width',
    height: 'height',
} as const;

type LayoutKey = (typeof LAYOUT_KEYS)[keyof typeof LAYOUT_KEYS];

interface MetadataValue {
    value: string | number | boolean;
    type: 'string' | 'number' | 'boolean';
}

export type Metadata = Record<string, MetadataValue>;

export const parseSchemaFile = (content: string): NormalizedModel =>
    new Parser().parse(content, 'dbmlv2').normalize();

export const exportSchemaFile = (model: NormalizedModel): string =>
    ModelExporter.export(model, 'dbml');

export const readLayoutNumber = (
    metadata: Metadata | undefined,
    key: LayoutKey
): number | undefined => {
    const entry = metadata?.[key];
    return entry?.type === 'number' ? Number(entry.value) : undefined;
};

/**
 * Coordinates are rounded so that dragging a table by a fraction of a pixel
 * does not rewrite the file.
 */
export const writeLayoutNumber = (
    metadata: Metadata,
    key: LayoutKey,
    value: number | null | undefined
): void => {
    if (value === null || value === undefined) {
        delete metadata[key];
        return;
    }

    metadata[key] = { value: Math.round(value), type: 'number' };
};

export const databaseTypeFromModel = (model: NormalizedModel): DatabaseType => {
    const declaredType = Object.values(model.database)[0]?.databaseType;
    if (!declaredType) {
        return DatabaseType.GENERIC;
    }

    const comparableName = (name: string) =>
        name.toLowerCase().replace(/[^a-z]/g, '');

    return (
        Object.values(DatabaseType).find(
            (databaseType) =>
                comparableName(databaseType) === comparableName(declaredType)
        ) ?? DatabaseType.GENERIC
    );
};

/**
 * The ChartDB importer does not know about layout: it gets the schema without
 * Metadata blocks, table groups or sticky notes, which are read separately.
 */
export const schemaOnlyContent = (model: NormalizedModel): string => {
    const schemaOnlyModel: NormalizedModel = structuredClone(model);

    Object.values(schemaOnlyModel.tables).forEach((table) => {
        table.metadata = {};
        table.groupId = null;
    });
    Object.values(schemaOnlyModel.fields).forEach((field) => {
        field.metadata = {};
    });
    Object.values(schemaOnlyModel.schemas).forEach((schema) => {
        schema.tableGroupIds = [];
    });
    Object.values(schemaOnlyModel.database).forEach((database) => {
        database.noteIds = [];
    });
    schemaOnlyModel.tableGroups = {};
    schemaOnlyModel.notes = {};

    return exportSchemaFile(schemaOnlyModel);
};
