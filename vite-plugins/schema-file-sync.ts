import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import {
    HTTP_CONFLICT,
    SCHEMA_FILE_CHANGED_EVENT,
    SCHEMA_FILE_ENDPOINT,
} from '../src/lib/schema-file/schema-file-protocol';

const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_FORBIDDEN = 403;
const HTTP_METHOD_NOT_ALLOWED = 405;
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

const hashOf = (content: string) =>
    createHash('sha256').update(content).digest('hex');

/**
 * Serves one DBML file to the editor, writes it back and tells the editor
 * when it changes on disk. Only the file given at launch is reachable, and
 * only from the dev server's own origin: any page open in the browser could
 * otherwise write to the disk through this endpoint.
 */
export const schemaFileSync = (schemaFile: string | undefined): Plugin => ({
    name: 'schema-file-sync',
    apply: 'serve',
    config: () => ({
        define: {
            'import.meta.env.VITE_SCHEMA_FILE_SYNC': JSON.stringify(
                schemaFile ? 'true' : 'false'
            ),
        },
    }),
    configureServer(server) {
        if (!schemaFile) {
            return;
        }

        const filePath = path.resolve(schemaFile);
        if (!existsSync(filePath)) {
            throw new Error(
                `Schema file not found: ${filePath} (CHARTDB_SCHEMA_FILE)`
            );
        }

        watchSchemaFile(server, filePath);
        server.middlewares.use(SCHEMA_FILE_ENDPOINT, (request, response) => {
            handleRequest(filePath, request, response).catch((error) => {
                server.config.logger.error(String(error));
                respond(response, HTTP_BAD_REQUEST, { error: String(error) });
            });
        });
    },
});

const watchSchemaFile = (server: ViteDevServer, filePath: string): void => {
    server.watcher.add(filePath);

    const notify = async (changedPath: string) => {
        if (path.resolve(changedPath) !== filePath) {
            return;
        }

        const content = await readFile(filePath, 'utf8');
        server.ws.send({
            type: 'custom',
            event: SCHEMA_FILE_CHANGED_EVENT,
            data: { hash: hashOf(content) },
        });
    };

    server.watcher.on('change', notify);
    server.watcher.on('add', notify);
};

const isLocalHost = (host: string | undefined) =>
    !!host &&
    LOCAL_HOSTNAMES.some(
        (hostname) => host === hostname || host.startsWith(`${hostname}:`)
    );

const isSameOrigin = (request: IncomingMessage) => {
    const origin = request.headers.origin;
    return !origin || origin === `http://${request.headers.host}`;
};

const handleRequest = async (
    filePath: string,
    request: IncomingMessage,
    response: ServerResponse
): Promise<void> => {
    if (!isLocalHost(request.headers.host) || !isSameOrigin(request)) {
        respond(response, HTTP_FORBIDDEN, { error: 'Forbidden' });
        return;
    }

    if (request.method === 'GET') {
        const content = await readFile(filePath, 'utf8');
        respond(response, HTTP_OK, {
            content,
            hash: hashOf(content),
            name: path.basename(filePath),
        });
        return;
    }

    if (request.method === 'PUT' && request.headers.origin) {
        const body = await readBody(request);
        await serializeWrite(() => saveSchemaFile(filePath, body, response));
        return;
    }

    respond(response, HTTP_METHOD_NOT_ALLOWED, { error: 'Method not allowed' });
};

let pendingWrite: Promise<void> = Promise.resolve();

/**
 * Writes run one after the other: two editor tabs saving at the same time
 * would otherwise both pass the hash check before either writes.
 */
const serializeWrite = (write: () => Promise<void>): Promise<void> => {
    const next = pendingWrite.then(write);
    pendingWrite = next.catch(() => undefined);
    return next;
};

/**
 * The write is refused when the file changed since the editor last read it,
 * so that an edit made meanwhile by hand or by another tool is not lost.
 */
const saveSchemaFile = async (
    filePath: string,
    body: string,
    response: ServerResponse
): Promise<void> => {
    const { content, baseHash } = JSON.parse(body) as {
        content: string;
        baseHash: string;
    };
    const current = await readFile(filePath, 'utf8');

    if (hashOf(current) !== baseHash) {
        respond(response, HTTP_CONFLICT, {
            content: current,
            hash: hashOf(current),
            name: path.basename(filePath),
        });
        return;
    }

    const temporaryPath = `${filePath}.chartdb-tmp`;
    await writeFile(temporaryPath, content, 'utf8');
    await rename(temporaryPath, filePath);
    respond(response, HTTP_OK, { hash: hashOf(content) });
};

const readBody = (request: IncomingMessage): Promise<string> =>
    new Promise((resolve, reject) => {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () =>
            resolve(Buffer.concat(chunks).toString('utf8'))
        );
        request.on('error', reject);
    });

const respond = (
    response: ServerResponse,
    status: number,
    body: Record<string, unknown>
): void => {
    response.statusCode = status;
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(body));
};
