import { buildSheetTooComplexContent, createSheetRender, SheetTooComplexError } from '../../commands/sheet/sheet-send';
import SheetController from '../../controllers/sheet.controller';
import rest from '../../configs/rest';
import { Routes } from 'discord-api-types/rest/v10';
import UserController from '../../controllers/user.controller';
import db from '../../configs/database';
import logger from '../../configs/logger';
import { Available_Languages } from '../../types/enums';
import { localization } from '../localization';
import {
    deactivateIrtSheets,
    isDiscordPayloadLimitError,
    isIrtAccessError,
    isPermanentIrtError,
    readDiscordPayloadLimit
} from './irt';
import { sendDirectMessage } from './discord-dm';

export interface SyncSheetResult {
    updated: number;
    failed: number;
    skipped: boolean;
    deactivated?: number;
}

export const MAX_IRT_SYNC_FAILURES = 5;

const MAX_CONCURRENT_SYNCS = 2;

const sheetQueues = new Map<number, Promise<SyncSheetResult>>();
const waiters: Array<() => void> = [];
let activeSyncs = 0;

function withConcurrencySlot<T>(task: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
        const run = () => {
            activeSyncs += 1;
            task()
                .then(resolve, reject)
                .finally(() => {
                    activeSyncs -= 1;
                    waiters.shift()?.();
                });
        };

        if (activeSyncs < MAX_CONCURRENT_SYNCS) {
            run();
        } else {
            waiters.push(run);
        }
    });
}

async function registerPermanentFailure(
    irtSheet: Irt_Sheet,
    sheetId: number,
    context: { sheetName?: string; sheetOwnerId?: number } = {}
): Promise<boolean> {
    const logContext = {
        sheet_id: sheetId,
        sheet_name: context.sheetName,
        sheet_owner_id: context.sheetOwnerId
    };
    const rows = await db.$queryRaw<Array<{ sync_failures: number }>>`
        UPDATE irt_sheets
        SET sync_failures = sync_failures + 1
        WHERE id = ${irtSheet.id}
        RETURNING sync_failures
    `;
    const row = rows[0];

    if (!row) {
        logger.warn(
            `IRT message ${irtSheet.msg_id} (sheet ${sheetId}) failed permanently and the link no longer exists.`,
            { event: 'sheet.sync.link_missing', ...logContext }
        );
        return false;
    }

    const failures = Number(row.sync_failures);

    if (failures < MAX_IRT_SYNC_FAILURES) {
        logger.warn(
            `IRT message ${irtSheet.msg_id} (sheet ${sheetId}) failed permanently; failure ${failures}/${MAX_IRT_SYNC_FAILURES}.`,
            { event: 'sheet.sync.message_missing', ...logContext, sync_failures: failures }
        );
        return false;
    }

    // O DELETE é condicionado ao contador: se outra instância sincronizou a
    // mensagem com sucesso entre o UPDATE e aqui, o contador foi zerado e o
    // vínculo continua válido — remover seria apagar uma sincronização boa.
    const removed = await db.$executeRaw`
        DELETE FROM irt_sheets
        WHERE id = ${irtSheet.id}
          AND sync_failures >= ${MAX_IRT_SYNC_FAILURES}
    `;

    logger.warn(
        removed > 0
            ? `IRT message ${irtSheet.msg_id} (sheet ${sheetId}) was removed after ${failures} consecutive failures.`
            : `IRT message ${irtSheet.msg_id} (sheet ${sheetId}) reached ${failures} failures but the link was kept (the counter was reset by a successful sync, or the link no longer exists).`,
        {
            event: removed > 0 ? 'sheet.sync.link_removed' : 'sheet.sync.link_kept',
            ...logContext,
            sync_failures: failures
        }
    );

    return removed > 0;
}

function describeSheet(sheet: Sheet): string {
    return `Sheet "${sheet.sheet_name}" (id ${sheet.id}, owner ${sheet.user_id})`;
}

/**
 * Relê os vínculos atuais antes de desativar: a lista carregada no início do
 * sync pode ter ficado stale (vínculo removido/criado no meio). Se a releitura
 * falhar, usa a lista inicial como fallback.
 */
async function refreshIrtSheets(
    sheet: Sheet,
    fallback: Irt_Sheet[],
    language: Available_Languages
): Promise<Irt_Sheet[]> {
    try {
        return (await SheetController.getIrtSheetBySheetId(sheet.id)) ?? [];
    } catch (err) {
        logger.error(err, {
            event: 'sheet.sync.link_refresh_failed',
            sheet_id: sheet.id,
            sheet_name: sheet.sheet_name,
            sheet_owner_id: sheet.user_id,
            language
        });

        return fallback;
    }
}

/**
 * Desativa os vínculos atuais com o aviso de ficha complexa. Uma falha de
 * banco/controller não pode esconder o caso de limite real: retorna
 * `failed: true` para o chamador logar `sheet.render.too_complex` mesmo assim.
 */
async function deactivateCurrentIrtSheets(
    sheet: Sheet,
    fallback: Irt_Sheet[],
    language: Available_Languages,
    content: string
): Promise<{ deactivated: number; failed: boolean }> {
    const current = await refreshIrtSheets(sheet, fallback, language);

    if (current.length === 0) {
        return { deactivated: 0, failed: false };
    }

    try {
        const deactivated = await deactivateIrtSheets(current, { content });

        return { deactivated, failed: false };
    } catch (err) {
        logger.error(err, {
            event: 'sheet.sync.deactivate_failed',
            sheet_id: sheet.id,
            sheet_name: sheet.sheet_name,
            sheet_owner_id: sheet.user_id,
            language
        });

        return { deactivated: 0, failed: true };
    }
}

function isPending(
    irtSheet: Irt_Sheet,
    marker: { last_synced_at: Date | string | null } | undefined,
    sheetLastUse: Date
): boolean {
    if (!marker?.last_synced_at) {
        return true;
    }

    const syncedAt = new Date(marker.last_synced_at).getTime();
    const sheetAt = new Date(sheetLastUse).getTime();

    return !Number.isFinite(syncedAt) || syncedAt < sheetAt;
}

async function syncSheetNow(data: {
    sheet: Sheet;
    language?: Available_Languages;
    user?: User & User_Config;
}): Promise<SyncSheetResult> {
    try {
        // Sem vínculo IRT não há o que sincronizar: não renderiza nem loga.
        // Um vínculo criado depois desta leitura entra no próximo evento do
        // site/reconciliação (a fila por ficha evita corrida de PATCHs).
        const irtSheets = (await SheetController.getIrtSheetBySheetId(data.sheet.id)) ?? [];

        if (irtSheets.length === 0) {
            return { updated: 0, failed: 0, skipped: true };
        }

        let language: Available_Languages | null = null;
        let user: (User & User_Config) | null = null;

        if (data.language) {
            language = data.language as Available_Languages;
        }

        if (data.user) {
            user = data.user;
        } else {
            const userDb = await UserController.getById(data.sheet.user_id);

            if (userDb) {
                user = userDb;
            } else {
                logger.warn(
                    `User with ID ${data.sheet.user_id} not found in database while syncing sheet with ID ${data.sheet.id}.`,
                    {
                        event: 'sheet.sync.user_missing',
                        sheet_id: data.sheet.id,
                        sheet_name: data.sheet.sheet_name,
                        sheet_owner_id: data.sheet.user_id
                    }
                );
                return { updated: 0, failed: 0, skipped: true };
            }
        }

        if (language == null) {
            // Usuário sem users_config (ex.: ficha editada direto no site)
            // não tem idioma salvo. Sem fallback, localization() devolveria
            // "Localization error" em todos os rótulos do embed.
            language = (user.language as Available_Languages) ?? Available_Languages['pt-br'];
        }

        let embeds;
        let limitations: { truncated: boolean; reasons: string[]; totalLength: number } | null = null;

        try {
            const render = createSheetRender({ ...data.sheet, user }, language);

            embeds = render.embeds;
            limitations = render.limitations;
        } catch (err) {
            if (err instanceof SheetTooComplexError) {
                const content = buildSheetTooComplexContent({ ...data.sheet, user }, language, err);
                const { deactivated, failed: deactivateFailed } = await deactivateCurrentIrtSheets(
                    data.sheet,
                    irtSheets,
                    language,
                    content
                );
                const detail =
                    err.details?.count !== undefined && err.details?.limit !== undefined
                        ? `, ${err.details.count}/${err.details.limit}`
                        : '';
                const deactivationNote = deactivateFailed
                    ? '; failed to deactivate IRT links.'
                    : deactivated > 0
                      ? `; ${deactivated} IRT link(s) deactivated.`
                      : '.';

                logger.warn(
                    `${describeSheet(data.sheet)} is too complex for Discord (${err.reason}${detail})${deactivationNote}`,
                    {
                        event: 'sheet.render.too_complex',
                        sheet_id: data.sheet.id,
                        sheet_name: data.sheet.sheet_name,
                        sheet_owner_id: data.sheet.user_id,
                        language,
                        reason: err.reason,
                        count: err.details?.count,
                        limit: err.details?.limit,
                        section: err.details?.section,
                        attribute: err.details?.attribute,
                        deactivated
                    }
                );

                return {
                    updated: 0,
                    failed: deactivateFailed ? 1 : 0,
                    skipped: false,
                    deactivated
                };
            }

            logger.error(err, {
                event: 'sheet.render.error',
                sheet_id: data.sheet.id,
                sheet_name: data.sheet.sheet_name,
                sheet_owner_id: data.sheet.user_id,
                language
            });

            return { updated: 0, failed: 1, skipped: false };
        }

        const markers = await db.$queryRaw<Array<{ id: number; last_synced_at: Date | string | null }>>`
            SELECT id, last_synced_at
            FROM irt_sheets
            WHERE sheet_id = ${data.sheet.id}
        `;
        const markerById = new Map(markers.map(marker => [marker.id, marker]));
        const pending = irtSheets.filter(irtSheet =>
            isPending(irtSheet, markerById.get(irtSheet.id), data.sheet.last_use)
        );

        if (pending.length === 0) {
            return { updated: 0, failed: 0, skipped: true };
        }

        if (limitations?.truncated) {
            logger.info(
                `${describeSheet(data.sheet)} rendered with limitations on Discord: ${limitations.reasons.join('; ')}`,
                {
                    event: 'sheet.render.limited',
                    sheet_id: data.sheet.id,
                    sheet_name: data.sheet.sheet_name,
                    sheet_owner_id: data.sheet.user_id,
                    language,
                    reasons: limitations.reasons,
                    count: limitations.reasons.length,
                    total_length: limitations.totalLength
                }
            );
        }

        let updated = 0;
        let failed = 0;
        let accessLost = false;

        for (let index = 0; index < pending.length; index += 1) {
            const irtSheet = pending[index];

            try {
                await rest.patch(Routes.channelMessage(`${irtSheet.channel_id}`, `${irtSheet.msg_id}`), {
                    body: {
                        embeds: embeds
                    },
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });

                await db.$executeRaw`
                    UPDATE irt_sheets
                    SET last_synced_at = ${data.sheet.last_use},
                        sync_failures = 0
                    WHERE id = ${irtSheet.id}
                `;

                updated += 1;
            } catch (err) {
                if (isDiscordPayloadLimitError(err)) {
                    // Limite real de payload do Discord: trata como ficha
                    // complexa (desativa vínculos com aviso), sem entrada no
                    // contador de 5 falhas.
                    const limit = readDiscordPayloadLimit(err);
                    const payloadError = new SheetTooComplexError(
                        'embeds',
                        'Discord rejected the sheet payload because of its limits',
                        limit !== null ? { limit } : undefined
                    );
                    const content = buildSheetTooComplexContent({ ...data.sheet, user }, language, payloadError);
                    const { deactivated, failed: deactivateFailed } = await deactivateCurrentIrtSheets(
                        data.sheet,
                        irtSheets,
                        language,
                        content
                    );
                    const deactivationNote = deactivateFailed
                        ? '; failed to deactivate IRT links.'
                        : deactivated > 0
                          ? `; ${deactivated} IRT link(s) deactivated.`
                          : '.';

                    logger.warn(
                        `${describeSheet(data.sheet)} hit a Discord payload limit (${limit ?? 'unknown'})${deactivationNote}`,
                        {
                            event: 'sheet.render.too_complex',
                            sheet_id: data.sheet.id,
                            sheet_name: data.sheet.sheet_name,
                            sheet_owner_id: data.sheet.user_id,
                            language,
                            reason: 'api-limit',
                            limit: limit ?? undefined,
                            deactivated
                        }
                    );

                    return {
                        updated,
                        failed: failed + (deactivateFailed ? 1 : 0),
                        skipped: false,
                        deactivated
                    };
                }

                failed += 1;
                logger.error(err, {
                    event: 'sheet.sync.message_failed',
                    sheet_id: data.sheet.id,
                    sheet_name: data.sheet.sheet_name,
                    sheet_owner_id: data.sheet.user_id,
                    language,
                    channel_id: String(irtSheet.channel_id),
                    msg_id: String(irtSheet.msg_id),
                    sync_failures: failed
                });

                if (isPermanentIrtError(err)) {
                    try {
                        const removed = await registerPermanentFailure(irtSheet, data.sheet.id, {
                            sheetName: data.sheet.sheet_name,
                            sheetOwnerId: data.sheet.user_id
                        });

                        if (removed && isIrtAccessError(err)) {
                            accessLost = true;
                        }
                    } catch (failureError) {
                        logger.error(failureError, {
                            event: 'sheet.sync.failure_record_failed',
                            sheet_id: data.sheet.id,
                            sheet_name: data.sheet.sheet_name,
                            sheet_owner_id: data.sheet.user_id
                        });
                    }
                }
            }

            if (index < pending.length - 1) {
                await new Promise(resolve => setTimeout(resolve, 3000));
            }
        }

        if (accessLost) {
            await sendDirectMessage(user.discord_id as unknown as string | undefined, {
                content: localization(language, 'sheet-sync|irt-access-lost', [
                    { replace: '$sheet$', value: data.sheet.sheet_name }
                ])
            });
        }

        return { updated, failed, skipped: false };
    } catch (err) {
        logger.error(err, {
            event: 'sheet.sync.error',
            sheet_id: data.sheet.id,
            sheet_name: data.sheet.sheet_name,
            sheet_owner_id: data.sheet.user_id
        });
        return { updated: 0, failed: 1, skipped: false };
    }
}

/**
 * Serializa sincronizações da mesma ficha e limita a concorrência global.
 * Assim um comando e um evento do site não aplicam embeds fora de ordem e
 * um burst de eventos não abre dezenas de PATCHs ao mesmo tempo.
 */
export default function syncSheet(data: {
    sheet: Sheet;
    language?: Available_Languages;
    user?: User & User_Config;
}): Promise<SyncSheetResult> {
    const sheetId = data.sheet.id;
    const previous =
        sheetQueues.get(sheetId) ??
        Promise.resolve<SyncSheetResult>({
            updated: 0,
            failed: 0,
            skipped: true
        });

    const next = previous
        .catch(() => undefined)
        .then(() => withConcurrencySlot(() => syncSheetNow(data)))
        .catch(err => {
            // Rede de segurança: a sincronização nunca pode deixar uma
            // rejeição solta para o chamador (que a ignora) nem sumir do log.
            logger.error(err, {
                event: 'sheet.sync.error',
                sheet_id: sheetId,
                sheet_name: data.sheet.sheet_name,
                sheet_owner_id: data.sheet.user_id
            });

            return {
                updated: 0,
                failed: 1,
                skipped: false
            };
        });

    sheetQueues.set(sheetId, next);

    void next
        .finally(() => {
            if (sheetQueues.get(sheetId) === next) {
                sheetQueues.delete(sheetId);
            }
        })
        .catch(() => undefined);

    return next;
}
