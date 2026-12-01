import { describe, expect, it } from 'vitest';
import type { Area } from '@/lib/domain/area';
import type { DBRelationship } from '@/lib/domain/db-relationship';
import { getTableDimensions, type DBTable } from '@/lib/domain/db-table';
import { arrangeTables } from '../table-layout';

const FIELD_NAMES = ['id', 'parent_id', 'name', 'created_at'];

/** Every table starts on the same spot: a diagram in a mess. */
const table = (name: string): DBTable => ({
    id: name,
    name,
    x: 40,
    y: 40,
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

const relationship = (parent: string, child: string): DBRelationship => ({
    id: `${parent}>${child}`,
    name: `${parent}_${child}`,
    sourceTableId: parent,
    targetTableId: child,
    sourceFieldId: `${parent}.id`,
    targetFieldId: `${child}.parent_id`,
    sourceCardinality: 'one',
    targetCardinality: 'many',
    createdAt: 0,
});

const TABLES = [
    'teams',
    'players',
    'matches',
    'scores',
    'stadiums',
    'seasons',
    'sponsors',
].map(table);

/** `teams` is the hub, `sponsors` has no relationship. */
const RELATIONSHIPS = [
    relationship('teams', 'players'),
    relationship('teams', 'matches'),
    relationship('teams', 'scores'),
    relationship('matches', 'scores'),
    relationship('stadiums', 'matches'),
    relationship('seasons', 'matches'),
];

const AREA: Area = {
    id: 'area',
    name: 'Venues',
    x: 0,
    y: 0,
    width: 700,
    height: 500,
    color: '#cccccc',
};

const boxOf = (candidate: DBTable) => ({
    x: candidate.x,
    y: candidate.y,
    ...getTableDimensions(candidate),
});

type Box = ReturnType<typeof boxOf> | Area;

const overlap = (first: Box, second: Box): boolean =>
    first.x < second.x + second.width &&
    second.x < first.x + first.width &&
    first.y < second.y + second.height &&
    second.y < first.y + first.height;

const overlappingPairs = (tables: DBTable[]): string[] =>
    tables.flatMap((first, index) =>
        tables
            .slice(index + 1)
            .filter((second) => overlap(boxOf(first), boxOf(second)))
            .map((second) => `${first.name} / ${second.name}`)
    );

const positionsByName = (tables: DBTable[]) =>
    Object.fromEntries(tables.map(({ name, x, y }) => [name, { x, y }]));

/** A layout searches for up to a few seconds, some tests need several. */
const LAYOUT_TIMEOUT_MS = 60_000;

describe('arranging a whole diagram', () => {
    it(
        'should move the tables apart, wherever they were',
        () => {
            // Act
            const arranged = arrangeTables({
                tables: TABLES,
                relationships: RELATIONSHIPS,
            });

            // Assert
            expect(arranged.map(({ id }) => id)).toEqual(
                TABLES.map(({ id }) => id)
            );
            expect(overlappingPairs(arranged)).toEqual([]);
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should give the same layout every time',
        () => {
            // Act
            const firstTime = arrangeTables({
                tables: TABLES,
                relationships: RELATIONSHIPS,
            });
            const secondTime = arrangeTables({
                tables: firstTime,
                relationships: RELATIONSHIPS,
            });

            // Assert
            expect(positionsByName(secondTime)).toEqual(
                positionsByName(firstTime)
            );
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should leave the tables of an area where they are',
        () => {
            // Setup
            const inArea: Record<string, { x: number; y: number }> = {
                stadiums: { x: 60, y: 60 },
                seasons: { x: 400, y: 60 },
            };
            const tables = TABLES.map((candidate) => ({
                ...candidate,
                ...(inArea[candidate.name] ?? { x: 2000, y: 2000 }),
            }));

            // Act
            const arranged = arrangeTables({
                tables,
                relationships: RELATIONSHIPS,
                areas: [AREA],
            });

            // Assert
            expect(positionsByName(arranged)).toMatchObject(inArea);
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should keep the other tables off the areas',
        () => {
            // Setup
            const tables = TABLES.map((candidate) =>
                candidate.name === 'stadiums'
                    ? { ...candidate, x: 60, y: 60 }
                    : { ...candidate, x: 2000, y: 2000 }
            );

            // Act
            const arranged = arrangeTables({
                tables,
                relationships: RELATIONSHIPS,
                areas: [AREA],
            });

            // Assert
            const onArea = arranged.filter(
                (candidate) =>
                    candidate.name !== 'stadiums' &&
                    overlap(boxOf(candidate), AREA)
            );
            expect(onArea).toEqual([]);
            expect(overlappingPairs(arranged)).toEqual([]);
        },
        LAYOUT_TIMEOUT_MS
    );
});
