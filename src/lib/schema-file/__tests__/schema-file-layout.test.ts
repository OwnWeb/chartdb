import { describe, expect, it } from 'vitest';
import type { Diagram } from '@/lib/domain/diagram';
import { getTableDimensions, type DBTable } from '@/lib/domain/db-table';
import { layoutQuality } from '@/lib/table-layout/layout-cost';
import { boxOf, linksBetween } from '@/lib/table-layout/table-links';
import { diagramFromSchemaFile } from '../schema-file-reader';
import { schemaFileFromDiagram } from '../schema-file-writer';

/** A library: `books` is the hub, `audit_logs` and `feature_flags` are alone. */
const SCHEMA = `Table "branches" {
  "id" int [pk]
  "name" varchar(255)
}

Table "members" {
  "id" int [pk]
  "branch_id" int
  "email" varchar(255)
  "joined_at" timestamp
}

Table "authors" {
  "id" int [pk]
  "name" varchar(255)
}

Table "books" {
  "id" int [pk]
  "branch_id" int
  "title" varchar(255)
  "isbn" varchar(20)
  "published_at" date
  "pages" int
  "language" varchar(5)
  "shelf" varchar(10)
  "format" varchar(10)
  "weight" int
  "summary" text
  "created_at" timestamp
}

Table "book_author" {
  "book_id" int
  "author_id" int
}

Table "loans" {
  "id" int [pk]
  "book_id" int
  "member_id" int
  "due_at" date
}

Table "reservations" {
  "id" int [pk]
  "book_id" int
  "member_id" int
}

Table "reviews" {
  "id" int [pk]
  "book_id" int
  "member_id" int
  "rating" int
}

Table "audit_logs" {
  "id" int [pk]
  "payload" json
}

Table "feature_flags" {
  "name" varchar(50) [pk]
  "is_enabled" tinyint(1)
}

Ref:"branches"."id" < "members"."branch_id"

Ref:"branches"."id" < "books"."branch_id"

Ref:"books"."id" < "book_author"."book_id"

Ref:"authors"."id" < "book_author"."author_id"

Ref:"books"."id" < "loans"."book_id"

Ref:"members"."id" < "loans"."member_id"

Ref:"books"."id" < "reservations"."book_id"

Ref:"members"."id" < "reservations"."member_id"

Ref:"books"."id" < "reviews"."book_id"

Ref:"members"."id" < "reviews"."member_id"
`;

const POSITIONED = { books: { x: 0, y: 0 }, members: { x: 10, y: 20 } };

/** `books` and `members` are positioned on top of each other on purpose. */
const PARTLY_POSITIONED_SCHEMA = `${SCHEMA}
Metadata Table "books" {
  x: ${POSITIONED.books.x}
  y: ${POSITIONED.books.y}
}

Metadata Table "members" {
  x: ${POSITIONED.members.x}
  y: ${POSITIONED.members.y}
}
`;

const readSchema = (content: string) =>
    diagramFromSchemaFile({ content, name: 'schema.dbml' });

const table = (diagram: Diagram, name: string): DBTable =>
    diagram.tables!.find((candidate) => candidate.name === name)!;

const positionsByName = (diagram: Diagram) =>
    Object.fromEntries(
        diagram.tables!.map(({ name, x, y }) => [name, { x, y }])
    );

const overlap = (first: DBTable, second: DBTable): boolean => {
    const firstSize = getTableDimensions(first);
    const secondSize = getTableDimensions(second);
    return (
        first.x < second.x + secondSize.width &&
        second.x < first.x + firstSize.width &&
        first.y < second.y + secondSize.height &&
        second.y < first.y + firstSize.height
    );
};

const overlappingPairs = (tables: DBTable[]): string[] =>
    tables.flatMap((first, index) =>
        tables
            .slice(index + 1)
            .filter((second) => overlap(first, second))
            .map((second) => `${first.name} / ${second.name}`)
    );

/** The empty space between two tables, across or down. */
const gapBetween = (first: DBTable, second: DBTable): number => {
    const firstSize = getTableDimensions(first);
    const secondSize = getTableDimensions(second);
    return Math.max(
        first.x - (second.x + secondSize.width),
        second.x - (first.x + firstSize.width),
        first.y - (second.y + secondSize.height),
        second.y - (first.y + firstSize.height)
    );
};

/** From the left of a column to the left of the next one: further apart, two tables are not neighbours. */
const COLUMN_STEP = 384;

/** A layout searches for up to a few seconds, some tests need several. */
const LAYOUT_TIMEOUT_MS = 60_000;

describe('laying out the tables that have no position in the schema file', () => {
    it(
        'should not make any table overlap another one',
        async () => {
            // Act
            const diagram = await readSchema(SCHEMA);

            // Assert
            expect(diagram.tables).toHaveLength(10);
            expect(overlappingPairs(diagram.tables!)).toEqual([]);
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should give the same layout every time the file is read',
        async () => {
            // Act
            const firstRead = await readSchema(SCHEMA);
            // Another content string, so that the reader does not hand back
            // the layout it kept from the first read.
            const secondRead = await readSchema(`${SCHEMA}\n`);

            // Assert
            expect(positionsByName(secondRead)).toEqual(
                positionsByName(firstRead)
            );
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should read back the layout it wrote in the file',
        async () => {
            // Setup
            const diagram = await readSchema(SCHEMA);
            const moved: Diagram = {
                ...diagram,
                tables: diagram.tables!.map((candidate) => ({ ...candidate })),
            };

            // Act
            const written = schemaFileFromDiagram({
                base: { content: SCHEMA, diagram },
                diagram: moved,
            });
            const reloaded = await readSchema(written);

            // Assert
            expect(written).toContain('Metadata Table "books"');
            expect(positionsByName(reloaded)).toEqual(positionsByName(diagram));
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should put linked tables in the same column or in neighbouring ones',
        async () => {
            // Act
            const diagram = await readSchema(SCHEMA);

            // Assert
            const tableById = new Map(
                diagram.tables!.map((candidate) => [candidate.id, candidate])
            );
            const columnsApart = diagram.relationships!.map(
                ({ sourceTableId, targetTableId }) =>
                    Math.abs(
                        tableById.get(sourceTableId)!.x -
                            tableById.get(targetTableId)!.x
                    ) / COLUMN_STEP
            );
            expect(Math.max(...columnsApart)).toBeLessThanOrEqual(1);
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should draw no relationship behind a table, over another one or across one',
        async () => {
            // Act
            const diagram = await readSchema(SCHEMA);

            // Assert
            const quality = layoutQuality(
                diagram.tables!.map(boxOf),
                linksBetween(diagram.tables!, diagram.relationships!)
            );
            expect(quality).toMatchObject({
                hiddenLinks: 0,
                overlaps: 0,
                crossings: 0,
            });
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should never move a table positioned in the file',
        async () => {
            // Act
            const diagram = await readSchema(PARTLY_POSITIONED_SCHEMA);

            // Assert
            expect(table(diagram, 'books')).toMatchObject(POSITIONED.books);
            expect(table(diagram, 'members')).toMatchObject(POSITIONED.members);
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should place the other tables without overlapping the positioned ones',
        async () => {
            // Act
            const diagram = await readSchema(PARTLY_POSITIONED_SCHEMA);

            // Assert
            expect(overlappingPairs(diagram.tables!)).toEqual([
                'members / books',
            ]);
        },
        LAYOUT_TIMEOUT_MS
    );

    it(
        'should place a new table next to the positioned table it is linked to',
        async () => {
            // Setup
            const laidOut = await readSchema(SCHEMA);
            const withLayout = schemaFileFromDiagram({
                base: { content: SCHEMA, diagram: laidOut },
                diagram: {
                    ...laidOut,
                    tables: laidOut.tables!.map((candidate) => ({
                        ...candidate,
                    })),
                },
            });
            const withNewTable = `Table "fines" {
  "id" int [pk]
  "loan_id" int
}

Ref:"loans"."id" < "fines"."loan_id"

${withLayout}`;

            // Act
            const diagram = await readSchema(withNewTable);

            // Assert
            const fines = table(diagram, 'fines');
            const loans = table(diagram, 'loans');
            expect(gapBetween(fines, loans)).toBeLessThan(COLUMN_STEP);
            expect(overlappingPairs(diagram.tables!)).toEqual([]);
            expect(positionsByName(diagram)).toMatchObject(
                positionsByName(laidOut)
            );
        },
        LAYOUT_TIMEOUT_MS
    );
});
