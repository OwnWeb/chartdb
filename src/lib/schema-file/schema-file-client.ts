import {
    HTTP_CONFLICT,
    SCHEMA_FILE_CHANGED_EVENT,
    SCHEMA_FILE_ENDPOINT,
    type SchemaFileResponse,
} from './schema-file-protocol';

export const isSchemaFileSyncEnabled =
    import.meta.env.VITE_SCHEMA_FILE_SYNC === 'true';

export class SchemaFileConflictError extends Error {
    constructor(readonly diskFile: SchemaFileResponse) {
        super('The schema file changed on disk since it was read');
    }
}

const failure = async (response: Response) =>
    new Error(
        `Schema file request failed (${response.status}): ${await response.text()}`
    );

export const fetchSchemaFile = async (): Promise<SchemaFileResponse> => {
    const response = await fetch(SCHEMA_FILE_ENDPOINT);
    if (!response.ok) {
        throw await failure(response);
    }
    return response.json();
};

/** Returns the hash of the written content. */
export const saveSchemaFile = async (
    content: string,
    baseHash: string
): Promise<string> => {
    const response = await fetch(SCHEMA_FILE_ENDPOINT, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content, baseHash }),
    });

    if (response.status === HTTP_CONFLICT) {
        throw new SchemaFileConflictError(await response.json());
    }
    if (!response.ok) {
        throw await failure(response);
    }
    return (await response.json()).hash;
};

/** Returns the function that stops listening. */
export const onSchemaFileChanged = (
    callback: (hash: string) => void
): (() => void) => {
    const listener = ({ hash }: { hash: string }) => callback(hash);
    import.meta.hot?.on(SCHEMA_FILE_CHANGED_EVENT, listener);
    return () => import.meta.hot?.off(SCHEMA_FILE_CHANGED_EVENT, listener);
};
