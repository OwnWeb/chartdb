import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Diagram } from '@/lib/domain/diagram';
import type { DBTable } from '@/lib/domain/db-table';
import { diagramFromSchemaFile } from '../schema-file-reader';
import {
    schemaFileFromDiagram,
    StaleDiagramError,
} from '../schema-file-writer';
import {
    exportSchemaFile,
    parseSchemaFile,
    schemaOnlyContent,
} from '../schema-file-model';

const SCHEMA = `Project shop {
  database_type: 'MySQL'
  Note: 'Shop schema, kept as a note so that it survives the round trip'
}

Enum "order_status" {
  "NEW"
  "PAID" [note: 'Payment received']
}

Table "customers" [headerColor: #ff0000, note: 'People who order'] {
  "id" char(26) [pk]
  "email" varchar(255) [unique, not null]
  "is_active" tinyint(1) [not null, default: 0]
  "credit" "int unsigned" [not null, default: 0]
  "nickname" varchar(20) [default: 'none']
  "created_at" timestamp [default: \`now()\`]

  Indexes {
    (email, is_active)
    created_at [name: "customers_created_at_index"]
  }
}

Table "orders" {
  "id" char(26) [pk]
  "customer_id" char(26) [not null]
  "referrer_id" char(26) [note: 'No foreign key']
  "status" order_status [not null]
}

Ref:"customers"."id" < "orders"."customer_id" [delete: cascade]

Ref "no_fk_orders_referrer":"customers"."id" < "orders"."referrer_id"

TableGroup "sales" [color: #00ff00] {
  "customers"
  "orders"
}

Note welcome [color: #ffcc00] {
  'Read me first'
}

Metadata Table "customers" {
  x: 100
  y: 200
}

Metadata Table "orders" {
  x: 500
  y: -40
  width: 300
}

Metadata TableGroup "sales" {
  x: 50
  y: -100
  width: 900
  height: 700
}

Metadata Note welcome {
  x: -300
  y: 0
  width: 200
  height: 150
}
`;

const readSchema = (content: string) =>
    diagramFromSchemaFile({ content, name: 'schema.dbml' });

const write = (content: string, base: Diagram, diagram: Diagram) =>
    schemaFileFromDiagram({ base: { content, diagram: base }, diagram });

const table = (diagram: Diagram, name: string): DBTable =>
    diagram.tables!.find((candidate) => candidate.name === name)!;

const changedLines = (before: string, after: string) => {
    const beforeLines = before.split('\n');
    const afterLines = after.split('\n');
    return {
        removed: beforeLines.filter((line) => !afterLines.includes(line)),
        added: afterLines.filter((line) => !beforeLines.includes(line)),
    };
};

const editTable = (
    diagram: Diagram,
    name: string,
    edit: (table: DBTable) => DBTable
): Diagram => ({
    ...diagram,
    tables: diagram.tables!.map((candidate) =>
        candidate.name === name ? edit(candidate) : candidate
    ),
});

describe('reading the schema file', () => {
    it('should restore the layout, names and annotations written in the file', async () => {
        // Act
        const diagram = await readSchema(SCHEMA);

        // Assert
        const customers = table(diagram, 'customers');
        const orders = table(diagram, 'orders');
        expect(customers).toMatchObject({ x: 100, y: 200, color: '#ff0000' });
        expect(orders).toMatchObject({ x: 500, y: -40, width: 300 });
        expect(diagram.relationships!.map((rel) => rel.name)).toContain(
            'no_fk_orders_referrer'
        );
        expect(diagram.areas).toEqual([
            expect.objectContaining({
                name: 'sales',
                color: '#00ff00',
                x: 50,
                y: -100,
                width: 900,
                height: 700,
            }),
        ]);
        expect(customers.parentAreaId).toBe(diagram.areas![0].id);
        expect(diagram.notes).toEqual([
            expect.objectContaining({
                id: 'welcome',
                content: 'Read me first',
                x: -300,
            }),
        ]);
    });
});

describe('writing the schema file', () => {
    it('should write the file back unchanged when nothing was edited', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);

        // Act
        const written = write(SCHEMA, diagram, diagram);

        // Assert
        expect(written).toBe(exportSchemaFile(parseSchemaFile(SCHEMA)));
    });

    it('should give the same file when written twice in a row', async () => {
        // Setup
        const withoutLayout = SCHEMA.slice(0, SCHEMA.indexOf('Metadata'));
        const firstDiagram = await readSchema(withoutLayout);
        const firstWrite = write(withoutLayout, firstDiagram, firstDiagram);
        const secondDiagram = await readSchema(firstWrite);

        // Act
        const secondWrite = write(firstWrite, secondDiagram, secondDiagram);

        // Assert
        expect(secondWrite).toBe(firstWrite);
        expect(schemaOnlyContent(parseSchemaFile(firstWrite))).toBe(
            schemaOnlyContent(parseSchemaFile(withoutLayout))
        );
    });

    it('should only change the position of a moved table', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const moved = editTable(diagram, 'orders', (orders) => ({
            ...orders,
            x: 812.4,
            y: -60.6,
        }));

        // Act
        const written = write(SCHEMA, diagram, moved);

        // Assert
        expect(changedLines(write(SCHEMA, diagram, diagram), written)).toEqual({
            removed: ['  x: 500', '  y: -40'],
            added: ['  x: 812', '  y: -61'],
        });
    });

    it('should carry a column rename into its indexes and refs', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const renamed = editTable(diagram, 'customers', (customers) => ({
            ...customers,
            fields: customers.fields.map((field) =>
                field.name === 'email' ? { ...field, name: 'mail' } : field
            ),
        }));

        // Act
        const written = write(SCHEMA, diagram, renamed);

        // Assert
        expect(written).toContain('"mail" varchar(255) [unique, not null]');
        expect(written).toContain('(mail, is_active)');
        expect(written).not.toContain('email');
        expect(written).toContain('customers_created_at_index');
    });

    it('should keep the untouched attributes of an edited column', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const edited = editTable(diagram, 'customers', (customers) => ({
            ...customers,
            fields: customers.fields.map((field) =>
                field.name === 'is_active'
                    ? { ...field, comments: 'Disabled accounts are kept' }
                    : field
            ),
        }));

        // Act
        const written = write(SCHEMA, diagram, edited);

        // Assert
        expect(written).toContain(
            '"is_active" tinyint(1) [not null, default: 0, note: \'Disabled accounts are kept\']'
        );
        expect(written).toContain('"nickname" varchar(20) [default: \'none\']');
        expect(written).toContain('"created_at" timestamp [default: `now()`]');
    });

    it('should drop the refs of a removed table and keep the others', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const withoutOrders = {
            ...diagram,
            tables: diagram.tables!.filter((t) => t.name !== 'orders'),
            relationships: [],
        };

        // Act
        const written = write(SCHEMA, diagram, withoutOrders);

        // Assert
        expect(written).not.toContain('orders');
        expect(written).not.toContain('Ref');
        expect(written).toContain('Table "customers"');
        expect(() => parseSchemaFile(written)).not.toThrow();
    });

    it('should add a relationship drawn in the UI as an unnamed ref', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const customers = table(diagram, 'customers');
        const orders = table(diagram, 'orders');
        const withNewRelationship: Diagram = {
            ...diagram,
            tables: diagram.tables!.map((candidate) =>
                candidate.name === 'orders'
                    ? {
                          ...candidate,
                          fields: [
                              ...candidate.fields,
                              {
                                  ...candidate.fields[1],
                                  id: 'new-field',
                                  name: 'payer_id',
                                  nullable: true,
                                  comments: null,
                              },
                          ],
                      }
                    : candidate
            ),
            relationships: [
                ...diagram.relationships!,
                {
                    id: 'new-relationship',
                    name: 'orders_payer_id_customers_id',
                    sourceTableId: orders.id,
                    sourceFieldId: 'new-field',
                    targetTableId: customers.id,
                    targetFieldId: customers.fields[0].id,
                    sourceCardinality: 'many',
                    targetCardinality: 'one',
                    createdAt: Date.now(),
                },
            ],
        };

        // Act
        const written = write(SCHEMA, diagram, withNewRelationship);

        // Assert
        expect(written).toContain('"payer_id" char(26)');
        expect(written).toContain('Ref:"customers"."id" < "orders"."payer_id"');
        expect(written).toContain('Ref "no_fk_orders_referrer"');
    });

    it('should write a new area as a table group around its tables', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const withArea: Diagram = {
            ...diagram,
            areas: [
                ...diagram.areas!,
                {
                    id: 'new-area',
                    name: 'sales',
                    x: 0,
                    y: 0,
                    width: 10,
                    height: 10,
                    color: '#0000ff',
                },
            ],
            tables: diagram.tables!.map((candidate) =>
                candidate.name === 'orders'
                    ? { ...candidate, parentAreaId: 'new-area' }
                    : candidate
            ),
        };

        // Act
        const written = write(SCHEMA, diagram, withArea);

        // Assert
        expect(written).toContain(
            'TableGroup "sales 2" [color: #0000ff] {\n  "orders"\n}'
        );
        expect(written).toContain(
            'TableGroup "sales" [color: #00ff00] {\n  "customers"\n}'
        );
    });

    it('should keep the notes created in the UI after a reload', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const withNote: Diagram = {
            ...diagram,
            notes: [
                ...diagram.notes!,
                {
                    id: '4abc',
                    content: 'Ask the client',
                    x: 10,
                    y: 20,
                    width: 200,
                    height: 150,
                    color: '#ffe374',
                },
            ],
        };
        const written = write(SCHEMA, diagram, withNote);
        const reloaded = await readSchema(written);

        // Act
        const rewritten = write(written, reloaded, {
            ...reloaded,
            notes: reloaded.notes!.filter((note) => note.id !== 'welcome'),
        });

        // Assert
        expect(rewritten).toContain('Note note_4abc');
        expect(rewritten).not.toContain('Read me first');
    });
});

const LOCAL_SCHEMA = process.env.SCHEMA_FILE_ACCEPTANCE;

describe.skipIf(!LOCAL_SCHEMA || !existsSync(LOCAL_SCHEMA))(
    'acceptance on a real schema file (SCHEMA_FILE_ACCEPTANCE)',
    () => {
        it('should keep the whole schema through a read and a write', async () => {
            // Setup
            const content = readFileSync(LOCAL_SCHEMA as string, 'utf8');
            const diagram = await readSchema(content);

            // Act
            const written = write(content, diagram, diagram);
            const reloaded = await readSchema(written);
            const rewritten = write(written, reloaded, reloaded);

            // Assert
            expect(schemaOnlyContent(parseSchemaFile(written))).toBe(
                schemaOnlyContent(parseSchemaFile(content))
            );
            expect(rewritten).toBe(written);
        });
    }
);

describe('writing a diagram that does not come from the snapshot', () => {
    it('should refuse it instead of rewriting every table', async () => {
        // Setup
        const snapshotDiagram = await readSchema(SCHEMA);
        const otherRead = await readSchema(SCHEMA);

        // Act
        const writeOtherRead = () => write(SCHEMA, snapshotDiagram, otherRead);

        // Assert
        expect(writeOtherRead).toThrow(StaleDiagramError);
    });

    it('should still write a diagram whose tables were all deleted', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);

        // Act
        const written = write(SCHEMA, diagram, {
            ...diagram,
            tables: [],
            relationships: [],
        });

        // Assert
        expect(written).not.toMatch(/^Table "/m);
    });
});

describe('writing table groups', () => {
    it('should keep a group member the canvas took out of its area by itself', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const reassignedByCanvas = editTable(diagram, 'orders', (orders) => ({
            ...orders,
            parentAreaId: null,
        }));

        // Act
        const written = write(SCHEMA, diagram, reassignedByCanvas);

        // Assert
        expect(written).toContain(
            'TableGroup "sales" [color: #00ff00] {\n  "customers"\n  "orders"\n}'
        );
    });

    it('should take a table the user moved out of its area out of the group', async () => {
        // Setup
        const diagram = await readSchema(SCHEMA);
        const movedOut = editTable(diagram, 'orders', (orders) => ({
            ...orders,
            x: 2000,
            parentAreaId: null,
        }));

        // Act
        const written = write(SCHEMA, diagram, movedOut);

        // Assert
        expect(written).toContain(
            'TableGroup "sales" [color: #00ff00] {\n  "customers"\n}'
        );
    });
});
