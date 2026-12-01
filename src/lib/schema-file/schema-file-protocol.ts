/** Shared by the dev server plugin and the editor. */
export const SCHEMA_FILE_ENDPOINT = '/__schema-file';
export const SCHEMA_FILE_CHANGED_EVENT = 'schema-file:changed';
export const HTTP_CONFLICT = 409;

export interface SchemaFileResponse {
    content: string;
    hash: string;
    name: string;
}
