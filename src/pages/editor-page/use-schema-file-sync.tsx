import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAlert } from '@/context/alert-context/alert-context';
import { useToast } from '@/components/toast/use-toast';
import { useChartDB } from '@/hooks/use-chartdb';
import type { Diagram } from '@/lib/domain/diagram';
import {
    fetchSchemaFile,
    onSchemaFileChanged,
    SchemaFileConflictError,
    saveSchemaFile,
} from '@/lib/schema-file/schema-file-client';
import { SCHEMA_FILE_DIAGRAM_ID } from '@/lib/schema-file/schema-file-model';
import type { SchemaFileResponse } from '@/lib/schema-file/schema-file-protocol';
import { diagramFromSchemaFile } from '@/lib/schema-file/schema-file-reader';
import {
    schemaFileFromDiagram,
    StaleDiagramError,
    type SchemaFileSnapshot,
} from '@/lib/schema-file/schema-file-writer';

const SAVE_DELAY_MS = 800;
/** Reading again after the file changed under a load, then giving up. */
const MAX_LOAD_ATTEMPTS = 3;

interface DiskSnapshot extends SchemaFileSnapshot {
    hash: string;
    /** Counts the reads of the file: a save prepared before a read is dropped. */
    generation: number;
}

/**
 * Replaces the diagram loader when ChartDB is started on a schema file: the
 * file is the diagram, every edit is written back to it, and a change made on
 * disk (by hand, by an AI agent) shows up in the editor.
 *
 * Saves and disk notifications go through one queue, so that the
 * notification of our own write is handled once the snapshot knows its hash.
 */
export const useSchemaFileSync = () => {
    const [initialDiagram, setInitialDiagram] = useState<Diagram>();
    const { currentDiagram, updateDiagramData } = useChartDB();
    const { showAlert } = useAlert();
    const { toast } = useToast();
    const { t } = useTranslation();
    const navigate = useNavigate();

    const snapshotRef = useRef<DiskSnapshot>();
    const generationRef = useRef(0);
    const currentDiagramRef = useRef(currentDiagram);
    const queueRef = useRef<Promise<void>>(Promise.resolve());
    currentDiagramRef.current = currentDiagram;

    const enqueue = useCallback(
        (task: () => Promise<void>) => {
            queueRef.current = queueRef.current.then(task).catch((error) => {
                console.error(error);
                toast({
                    title: t('schema_file.error.title'),
                    description: String(error),
                    variant: 'destructive',
                });
            });
        },
        [t, toast]
    );

    /**
     * Positions computed for tables the file does not place are written at
     * once: until they are, the untouched diagram would differ from the file
     * and a disk change would be taken for a conflict. Returns null when the
     * file changed meanwhile.
     */
    const settleComputedLayout = useCallback(
        async (file: SchemaFileResponse, diagram: Diagram) => {
            const content = schemaFileFromDiagram({
                base: { content: file.content, diagram },
                diagram,
            });
            if (content === file.content) {
                return { content, hash: file.hash };
            }

            try {
                return {
                    content,
                    hash: await saveSchemaFile(content, file.hash),
                };
            } catch (error) {
                if (error instanceof SchemaFileConflictError) {
                    return null;
                }
                // A file that cannot be written still opens: only saving fails.
                console.error(error);
                toast({
                    title: t('schema_file.error.title'),
                    description: String(error),
                    variant: 'destructive',
                });
                return { content: file.content, hash: file.hash };
            }
        },
        [t, toast]
    );

    const loadDiskFile = useCallback(async () => {
        for (let attempt = 1; attempt <= MAX_LOAD_ATTEMPTS; attempt++) {
            const file = await fetchSchemaFile();
            const diagram = await diagramFromSchemaFile(file);
            const settled = await settleComputedLayout(file, diagram);
            if (!settled) {
                continue;
            }

            await updateDiagramData(diagram, { forceUpdateStorage: true });
            // Set once the diagram is in place: an edit of the previous diagram
            // made while it was stored must not be saved against this read.
            generationRef.current += 1;
            snapshotRef.current = {
                ...settled,
                diagram,
                generation: generationRef.current,
            };
            // React has not rendered the new diagram yet: a disk notification
            // handled meanwhile must compare the file with this one.
            currentDiagramRef.current = diagram;
            setInitialDiagram(diagram);
            return;
        }
        throw new Error('The schema file keeps changing while it is read');
    }, [settleComputedLayout, updateDiagramData]);

    const reloadFromDisk = useCallback(
        () => enqueue(loadDiskFile),
        [enqueue, loadDiskFile]
    );

    /** A diagram that cannot be compared with the file has no edits to keep. */
    const hasUnsavedEdits = useCallback(() => {
        const snapshot = snapshotRef.current;
        if (!snapshot) {
            return false;
        }

        try {
            return (
                schemaFileFromDiagram({
                    base: snapshot,
                    diagram: currentDiagramRef.current,
                }) !== snapshot.content
            );
        } catch (error) {
            if (error instanceof StaleDiagramError) {
                return false;
            }
            throw error;
        }
    }, []);

    /**
     * A diagram that shares no table with the file (another tab replaced it,
     * or the DBML panel replaced every table) cannot be written without loss:
     * the file is read again, and the user is told the edit was not saved.
     */
    const writeDiagram = useCallback(
        async (diagram: Diagram, baseHash: string) => {
            const snapshot = snapshotRef.current as DiskSnapshot;
            let content: string;
            try {
                content = schemaFileFromDiagram({ base: snapshot, diagram });
            } catch (error) {
                if (!(error instanceof StaleDiagramError)) {
                    throw error;
                }
                toast({
                    title: t('schema_file.stale.title'),
                    description: t('schema_file.stale.description'),
                    variant: 'destructive',
                });
                await loadDiskFile();
                return;
            }
            if (content === snapshot.content) {
                snapshotRef.current = { ...snapshot, diagram };
                return;
            }

            const hash = await saveSchemaFile(content, baseHash);
            snapshotRef.current = { ...snapshot, content, hash, diagram };
        },
        [loadDiskFile, t, toast]
    );

    const askAboutConflict = useCallback(() => {
        showAlert({
            title: t('schema_file.conflict.title'),
            description: t('schema_file.conflict.description'),
            actionLabel: t('schema_file.conflict.reload'),
            closeLabel: t('schema_file.conflict.keep_mine'),
            onAction: reloadFromDisk,
            onClose: () =>
                enqueue(async () => {
                    const diskFile = await fetchSchemaFile();
                    await writeDiagram(
                        currentDiagramRef.current,
                        diskFile.hash
                    );
                }),
        });
    }, [enqueue, reloadFromDisk, showAlert, t, writeDiagram]);

    /** Dropped when the file was read again after the save was prepared. */
    const save = useCallback(
        (diagram: Diagram, generation: number) =>
            enqueue(async () => {
                const snapshot = snapshotRef.current;
                if (!snapshot || snapshot.generation !== generation) {
                    return;
                }

                try {
                    await writeDiagram(diagram, snapshot.hash);
                } catch (error) {
                    if (!(error instanceof SchemaFileConflictError)) {
                        throw error;
                    }
                    askAboutConflict();
                }
            }),
        [askAboutConflict, enqueue, writeDiagram]
    );

    useEffect(() => {
        enqueue(async () => {
            await loadDiskFile();
            navigate(`/diagrams/${SCHEMA_FILE_DIAGRAM_ID}`, { replace: true });
        });
        // Loaded once, when the editor opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    useEffect(
        () =>
            onSchemaFileChanged((hash) =>
                enqueue(async () => {
                    if (hash === snapshotRef.current?.hash) {
                        return;
                    }
                    if (hasUnsavedEdits()) {
                        askAboutConflict();
                        return;
                    }
                    await loadDiskFile();
                })
            ),
        [askAboutConflict, enqueue, hasUnsavedEdits, loadDiskFile]
    );

    useEffect(() => {
        const snapshot = snapshotRef.current;
        if (
            !snapshot ||
            currentDiagram.id !== SCHEMA_FILE_DIAGRAM_ID ||
            currentDiagram === snapshot.diagram
        ) {
            return;
        }

        const generation = snapshot.generation;
        const timer = setTimeout(
            () => save(currentDiagram, generation),
            SAVE_DELAY_MS
        );
        return () => clearTimeout(timer);
    }, [currentDiagram, save]);

    return { initialDiagram };
};
