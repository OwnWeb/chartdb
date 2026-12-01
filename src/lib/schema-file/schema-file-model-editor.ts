import type {
    NormalizedField,
    NormalizedIndex,
    NormalizedModel,
    NormalizedTable,
    NormalizedTableGroup,
} from '@dbml/core';

type IdMap<T> = Record<number, T>;

export type RefRelation = '1' | '*';

export interface RefEndpointInput {
    fieldId: number;
    relation: RefRelation;
}

export interface IndexInput {
    name: string | null;
    unique: boolean;
    fieldNames: string[];
}

/**
 * Edits a normalized @dbml/core model in place, keeping its cross references
 * (ids lists on parents, endpoints, index columns) consistent so that the
 * DBML exporter can write it back.
 */
export class SchemaFileModelEditor {
    constructor(readonly model: NormalizedModel) {}

    get schemaId(): number {
        return Object.values(this.model.schemas)[0].id;
    }

    findTableId(name: string): number | undefined {
        return Object.values(this.model.tables).find(
            (table) => table.name === name
        )?.id;
    }

    findFieldId(tableId: number, name: string): number | undefined {
        return this.model.tables[tableId]?.fieldIds.find(
            (fieldId) => this.model.fields[fieldId].name === name
        );
    }

    table(tableId: number): NormalizedTable {
        return this.model.tables[tableId];
    }

    field(fieldId: number): NormalizedField {
        return this.model.fields[fieldId];
    }

    addTable(name: string): number {
        const id = nextId(this.model.tables);
        this.model.tables[id] = {
            id,
            name,
            alias: null,
            note: null,
            partials: [],
            recordIds: [],
            metadata: {},
            fieldIds: [],
            indexIds: [],
            checkIds: [],
            schemaId: this.schemaId,
            groupId: null,
        } as unknown as NormalizedTable;
        this.model.schemas[this.schemaId].tableIds.push(id);
        return id;
    }

    renameTable(tableId: number, name: string): void {
        this.model.tables[tableId].name = name;
        Object.values(this.model.endpoints)
            .filter((endpoint) =>
                endpoint.fieldIds.some(
                    (fieldId: number) =>
                        this.model.fields[fieldId]?.tableId === tableId
                )
            )
            .forEach((endpoint) => {
                endpoint.tableName = name;
            });
    }

    removeTable(tableId: number): void {
        const table = this.model.tables[tableId];
        [...table.fieldIds].forEach((fieldId) => this.removeField(fieldId));
        [...table.indexIds].forEach((indexId) => this.removeIndex(indexId));
        table.checkIds.forEach((checkId) => delete this.model.checks[checkId]);
        this.setTableGroup(tableId, null);
        removeFromList(this.model.schemas[table.schemaId].tableIds, tableId);
        delete this.model.tables[tableId];
    }

    addField(tableId: number, field: Partial<NormalizedField>): number {
        const id = nextId(this.model.fields);
        this.model.fields[id] = {
            id,
            unique: false,
            pk: false,
            note: null,
            injectedPartialId: null,
            checkIds: [],
            metadata: {},
            endpointIds: [],
            depEdgeIds: [],
            enumId: null,
            ...field,
            tableId,
        } as unknown as NormalizedField;
        this.model.tables[tableId].fieldIds.push(id);
        return id;
    }

    renameField(fieldId: number, name: string): void {
        const field = this.model.fields[fieldId];
        const previousName = field.name;
        field.name = name;

        this.tableIndexColumns(field.tableId)
            .filter(
                (column) =>
                    column.type === 'column' && column.value === previousName
            )
            .forEach((column) => {
                column.value = name;
            });
        field.endpointIds.forEach((endpointId) => {
            const endpoint = this.model.endpoints[endpointId];
            endpoint.fieldNames = endpoint.fieldNames.map((fieldName) =>
                fieldName === previousName ? name : fieldName
            );
        });
    }

    removeField(fieldId: number): void {
        const field = this.model.fields[fieldId];
        const refIds = new Set(
            field.endpointIds.map(
                (endpointId) => this.model.endpoints[endpointId].refId
            )
        );
        refIds.forEach((refId) => this.removeRef(refId));

        const table = this.model.tables[field.tableId];
        table.indexIds
            .filter((indexId) =>
                this.indexFieldNames(indexId).includes(field.name)
            )
            .forEach((indexId) => this.removeIndex(indexId));
        removeFromList(table.fieldIds, fieldId);
        delete this.model.fields[fieldId];
    }

    indexFieldNames(indexId: number): string[] {
        return this.model.indexes[indexId].columnIds.map(
            (columnId) => this.model.indexColumns[columnId].value
        );
    }

    findIndexId(tableId: number, index: IndexInput): number | undefined {
        const indexIds = this.model.tables[tableId].indexIds;
        const byName = index.name
            ? indexIds.find(
                  (indexId) => this.model.indexes[indexId].name === index.name
              )
            : undefined;

        return (
            byName ??
            indexIds.find((indexId) =>
                sameOrderedList(this.indexFieldNames(indexId), index.fieldNames)
            )
        );
    }

    addIndex(tableId: number, index: IndexInput): void {
        const id = nextId(this.model.indexes);
        const columnIds = index.fieldNames.map((fieldName) => {
            const columnId = nextId(this.model.indexColumns);
            this.model.indexColumns[columnId] = {
                id: columnId,
                type: 'column',
                value: fieldName,
                indexId: id,
            };
            return columnId;
        });
        this.model.indexes[id] = {
            id,
            name: index.name,
            note: null,
            columnIds,
            tableId,
            ...(index.unique ? { unique: true } : {}),
        } as unknown as NormalizedIndex;
        this.model.tables[tableId].indexIds.push(id);
    }

    removeIndex(indexId: number): void {
        const index = this.model.indexes[indexId];
        index.columnIds.forEach(
            (columnId) => delete this.model.indexColumns[columnId]
        );
        removeFromList(this.model.tables[index.tableId].indexIds, indexId);
        delete this.model.indexes[indexId];
    }

    findRefId(fieldIds: number[]): number | undefined {
        return Object.values(this.model.refs).find((ref) =>
            sameSet(
                ref.endpointIds.flatMap(
                    (endpointId: number) =>
                        this.model.endpoints[endpointId].fieldIds
                ),
                fieldIds
            )
        )?.id;
    }

    addRef(name: string | null, endpoints: RefEndpointInput[]): void {
        const refId = nextId(this.model.refs);
        const endpointIds = endpoints.map(({ fieldId, relation }) => {
            const field = this.model.fields[fieldId];
            const endpointId = nextId(this.model.endpoints);
            this.model.endpoints[endpointId] = {
                id: endpointId,
                schemaName: null,
                tableName: this.model.tables[field.tableId].name,
                fieldNames: [field.name],
                relation,
                refId,
                fieldIds: [fieldId],
            };
            field.endpointIds.push(endpointId);
            return endpointId;
        });
        this.model.refs[refId] = {
            id: refId,
            name,
            note: null,
            metadata: {},
            endpointIds,
            schemaId: this.schemaId,
        } as unknown as NormalizedModel['refs'][number];
        this.model.schemas[this.schemaId].refIds.push(refId);
    }

    setRefRelations(refId: number, relations: Map<number, RefRelation>): void {
        this.model.refs[refId].endpointIds.forEach((endpointId) => {
            const endpoint = this.model.endpoints[endpointId];
            const relation = relations.get(endpoint.fieldIds[0]);
            if (relation) {
                endpoint.relation = relation;
            }
        });
    }

    removeRef(refId: number): void {
        const ref = this.model.refs[refId];
        if (!ref) {
            return;
        }

        ref.endpointIds.forEach((endpointId) => {
            this.model.endpoints[endpointId].fieldIds.forEach((fieldId) => {
                const field = this.model.fields[fieldId];
                if (field) {
                    removeFromList(field.endpointIds, endpointId);
                }
            });
            delete this.model.endpoints[endpointId];
        });
        removeFromList(this.model.schemas[ref.schemaId].refIds, refId);
        delete this.model.refs[refId];
    }

    findTableGroupId(name: string): number | undefined {
        return Object.values(this.model.tableGroups).find(
            (group) => group.name === name
        )?.id;
    }

    addTableGroup(name: string): number {
        const id = nextId(this.model.tableGroups);
        this.model.tableGroups[id] = {
            id,
            name,
            note: null,
            metadata: {},
            tableIds: [],
            schemaId: this.schemaId,
        } as unknown as NormalizedTableGroup;
        this.model.schemas[this.schemaId].tableGroupIds.push(id);
        return id;
    }

    removeTableGroup(groupId: number): void {
        const group = this.model.tableGroups[groupId];
        [...group.tableIds].forEach((tableId) =>
            this.setTableGroup(tableId, null)
        );
        removeFromList(
            this.model.schemas[group.schemaId].tableGroupIds,
            groupId
        );
        delete this.model.tableGroups[groupId];
    }

    setTableGroup(tableId: number, groupId: number | null): void {
        const table = this.model.tables[tableId];
        if (table.groupId === groupId) {
            return;
        }

        if (table.groupId !== null && table.groupId !== undefined) {
            const previousGroup = this.model.tableGroups[table.groupId];
            if (previousGroup) {
                removeFromList(previousGroup.tableIds, tableId);
            }
        }
        table.groupId = groupId;
        if (groupId !== null) {
            this.model.tableGroups[groupId].tableIds.push(tableId);
        }
    }

    findStickyNoteId(name: string): number | undefined {
        return Object.values(this.model.notes).find(
            (note) => note.name === name
        )?.id;
    }

    addStickyNote(name: string): number {
        const id = nextId(this.model.notes);
        this.model.notes[id] = {
            id,
            name,
            content: '',
            metadata: {},
        } as unknown as NormalizedModel['notes'][number];
        Object.values(this.model.database)[0].noteIds.push(id);
        return id;
    }

    removeStickyNote(noteId: number): void {
        removeFromList(Object.values(this.model.database)[0].noteIds, noteId);
        delete this.model.notes[noteId];
    }

    findEnumId(name: string): number | undefined {
        return Object.values(this.model.enums).find(
            (modelEnum) => modelEnum.name === name
        )?.id;
    }

    addEnum(name: string): number {
        const id = nextId(this.model.enums);
        this.model.enums[id] = {
            id,
            name,
            note: null,
            valueIds: [],
            fieldIds: [],
            schemaId: this.schemaId,
        } as unknown as NormalizedModel['enums'][number];
        this.model.schemas[this.schemaId].enumIds.push(id);
        return id;
    }

    /** Existing values are kept by name, so that their notes survive. */
    setEnumValues(enumId: number, values: string[]): void {
        const modelEnum = this.model.enums[enumId];
        const valueIdsByName = new Map(
            modelEnum.valueIds.map((valueId) => [
                this.model.enumValues[valueId].name,
                valueId,
            ])
        );

        modelEnum.valueIds
            .filter(
                (valueId) =>
                    !values.includes(this.model.enumValues[valueId].name)
            )
            .forEach((valueId) => delete this.model.enumValues[valueId]);

        modelEnum.valueIds = values.map((value) => {
            const existingId = valueIdsByName.get(value);
            if (existingId !== undefined) {
                return existingId;
            }

            const valueId = nextId(this.model.enumValues);
            this.model.enumValues[valueId] = {
                id: valueId,
                name: value,
                note: null,
                enumId,
            };
            return valueId;
        });
    }

    removeEnum(enumId: number): void {
        const modelEnum = this.model.enums[enumId];
        modelEnum.valueIds.forEach(
            (valueId) => delete this.model.enumValues[valueId]
        );
        removeFromList(this.model.schemas[modelEnum.schemaId].enumIds, enumId);
        delete this.model.enums[enumId];
    }

    private tableIndexColumns(tableId: number) {
        return this.model.tables[tableId].indexIds.flatMap((indexId) =>
            this.model.indexes[indexId].columnIds.map(
                (columnId) => this.model.indexColumns[columnId]
            )
        );
    }
}

const nextId = <T>(items: IdMap<T>): number =>
    Math.max(0, ...Object.keys(items).map(Number)) + 1;

const removeFromList = (list: number[], value: number): void => {
    const position = list.indexOf(value);
    if (position >= 0) {
        list.splice(position, 1);
    }
};

const sameOrderedList = (left: string[], right: string[]) =>
    left.length === right.length &&
    left.every((value, position) => value === right[position]);

const sameSet = (left: number[], right: number[]) =>
    sameOrderedList(
        [...left].sort().map(String),
        [...right].sort().map(String)
    );
