import { describe, expect, it } from 'vitest';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import type { DBTable } from '@/lib/domain/db-table';
import { relationshipDrawings } from '../table-links';

const STUB = 35;
const FIELD_NAMES = ['id', 'first_id', 'second_id', 'third_id'];

const table = (name: string, x: number, y: number): DBTable => ({
    id: name,
    name,
    x,
    y,
    fields: FIELD_NAMES.map((fieldName) => ({
        id: `${name}.${fieldName}`,
        name: fieldName,
        type: { id: 'int', name: 'int' },
        primaryKey: fieldName === 'id',
        unique: fieldName === 'id',
        nullable: false,
        createdAt: 0,
    })),
    indexes: [],
    color: '#000000',
    isView: false,
    createdAt: 0,
});

const relationship = (sourceFieldId: string, targetFieldId: string) =>
    ({
        id: `${sourceFieldId}>${targetFieldId}`,
        name: `${sourceFieldId}>${targetFieldId}`,
        sourceTableId: sourceFieldId.split('.')[0],
        targetTableId: targetFieldId.split('.')[0],
        sourceFieldId,
        targetFieldId,
        sourceCardinality: 'one',
        targetCardinality: 'many',
        createdAt: 0,
    }) satisfies DBRelationship;

describe('telling the canvas how to draw the relationships', () => {
    it('should say nothing about a relationship that is drawn on its own', () => {
        // Setup
        const tables = [table('left', 0, 0), table('right', 400, 300)];
        const relationships = [relationship('left.id', 'right.first_id')];

        // Act
        const drawings = relationshipDrawings({
            tables,
            relationships,
            stub: STUB,
        });

        // Assert
        expect(drawings.size).toBe(0);
    });

    it('should give a lane to each relationship of a corridor', () => {
        // Setup
        const tables = [table('left', 0, 0), table('right', 400, 300)];
        const relationships = [
            relationship('left.id', 'right.first_id'),
            relationship('left.first_id', 'right.second_id'),
        ];

        // Act
        const drawings = relationshipDrawings({
            tables,
            relationships,
            stub: STUB,
        });

        // Assert
        const offsets = relationships.map(
            ({ id }) => drawings.get(id)?.laneOffset
        );
        expect(offsets.every((offset) => offset !== undefined)).toBe(true);
        expect(new Set(offsets).size).toBe(2);
    });

    it('should pin the relationship another one jumps over, even alone in its corridor', () => {
        // Setup
        const tables = [
            table('top', 400, 0),
            table('bottom', 400, 600),
            table('left', 0, 300),
            table('far', 1000, 300),
        ];
        const loop = relationship('top.id', 'bottom.first_id');
        const through = relationship('left.id', 'far.first_id');
        const loopX = 400 - STUB;
        const rowOfLeftId = 300 + 58;

        // Act
        const drawings = relationshipDrawings({
            tables,
            relationships: [loop, through],
            stub: STUB,
        });

        // Assert
        expect(drawings.get(through.id)).toEqual({
            laneOffset: undefined,
            bridges: [{ x: loopX, y: rowOfLeftId }],
        });
        expect(drawings.get(loop.id)).toEqual({ laneOffset: 0, bridges: [] });
    });
});
