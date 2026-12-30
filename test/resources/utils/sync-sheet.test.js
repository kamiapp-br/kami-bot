jest.mock('../../../src/configs/rest', () => require('../../mocks/rest'));
jest.mock('../../../src/configs/database', () => require('../../mocks/database'));
jest.mock('../../../src/commands/sheet/sheet-send', () => {
    class SheetTooComplexError extends Error {
        constructor(reason = 'embeds', message = 'too complex', details) {
            super(message);
            this.reason = reason;
            this.details = details;
        }
    }

    return {
        createSheetRender: jest.fn(() => ({
            embeds: [{ title: 'embed' }],
            limitations: { truncated: false, reasons: [], totalLength: 28 }
        })),
        createSheetEmbed: jest.fn(() => [{ title: 'embed' }]),
        buildSheetTooComplexContent: jest.fn(() => 'FICHA COMPLEXA'),
        SheetTooComplexError
    };
});

const sheetSendMock = require('../../../src/commands/sheet/sheet-send');
const syncSheetModule = require('../../../src/resources/utils/sync-sheet');
const syncSheet = syncSheetModule.default;
const { MAX_IRT_SYNC_FAILURES } = syncSheetModule;
const rest = require('../../../src/configs/rest').default;
const db = require('../../../src/configs/database').default;
const logger = require('../../../src/configs/logger').default;
const {
    fakeSheetRow,
    fakeUserRow,
    setupDefaultDbMocks,
    setupDefaultRestMocks
} = require('../../helpers/mock-factories');

const sheet = fakeSheetRow({
    id: 10,
    last_use: new Date('2026-11-06T15:00:00Z')
});
const user = fakeUserRow({ id: 1 });

describe('syncSheet', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        setupDefaultRestMocks(rest);
        setupDefaultDbMocks(db);
        sheetSendMock.createSheetRender.mockImplementation(() => ({
            embeds: [{ title: 'embed' }],
            limitations: { truncated: false, reasons: [], totalLength: 28 }
        }));
        sheetSendMock.buildSheetTooComplexContent.mockReturnValue('FICHA COMPLEXA');
        db.$executeRaw.mockResolvedValue(1);
        db.$queryRaw.mockResolvedValue([{ id: 7, last_synced_at: null }]);
    });

    it('atualiza cada mensagem IRT e grava last_synced_at', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 1, failed: 0, skipped: false });
        expect(rest.patch).toHaveBeenCalledWith(
            expect.stringContaining('/channels/222222222222222222/messages/111111111111111111'),
            expect.objectContaining({ body: expect.objectContaining({ embeds: expect.any(Array) }) })
        );
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(db.$executeRaw.mock.calls[0][0].join('')).toContain('sync_failures = 0');
    });

    it('mantém last_synced_at sem atualizar quando o Discord falha', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        rest.patch.mockRejectedValueOnce(new Error('Discord fora'));

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$executeRaw).not.toHaveBeenCalled();
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
    });

    it('conta Unknown Message e mantém o vínculo abaixo do limite', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: 1 }]);
        rest.patch.mockRejectedValueOnce({ rawError: { code: 10008, message: 'Unknown Message' } });

        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$queryRaw).toHaveBeenCalledTimes(2);
        const updateSql = db.$queryRaw.mock.calls[1][0].join('?');

        expect(updateSql).toContain('sync_failures = sync_failures + 1');
        expect(updateSql).toContain('WHERE id = ?');
        expect(db.$queryRaw.mock.calls[1].slice(1)).toEqual([7]);
        expect(db.$executeRaw).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('failure 1/5'),
            expect.objectContaining({
                event: 'sheet.sync.message_missing',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                sync_failures: 1
            })
        );

        warn.mockRestore();
    });

    it('não loga sheet.render.limited nem faz PATCH quando não há vínculos pendentes', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw.mockResolvedValue([{ id: 7, last_synced_at: sheet.last_use }]);
        sheetSendMock.createSheetRender.mockImplementation(() => ({
            embeds: [{ title: 'embed' }],
            limitations: { truncated: true, reasons: ['motivo A'], totalLength: 123 }
        }));
        const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 0, skipped: true });
        expect(rest.patch).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();

        info.mockRestore();
    });

    it('remove o vínculo IRT ao atingir o limite de Unknown Message', async () => {
        expect(MAX_IRT_SYNC_FAILURES).toBe(5);
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);
        rest.patch.mockRejectedValueOnce({ code: 10008, message: 'Unknown Message' });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);

        const sql = db.$executeRaw.mock.calls[0][0].join('?');

        expect(sql).toContain('DELETE FROM irt_sheets');
        expect(sql).toContain('WHERE id = ?');
        // A remoção só acontece se o contador ainda estiver no limite: se outra
        // instância sincronizou a mensagem com sucesso no meio do caminho, o
        // contador foi zerado e o vínculo é válido.
        expect(sql).toContain('sync_failures >= ?');
        expect(db.$executeRaw.mock.calls[0].slice(1)).toEqual([7, 5]);
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('was removed after 5 consecutive failures'),
            expect.objectContaining({
                event: 'sheet.sync.link_removed',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                sync_failures: 5
            })
        );

        warn.mockRestore();
    });

    it('remove o vínculo e envia DM ao dono quando perde o acesso na 5ª falha', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);
        rest.patch.mockRejectedValueOnce(Object.assign(new Error('Missing Access'), { code: 50001, status: 403 }));
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        const deleteSql = db.$executeRaw.mock.calls[0][0].join('?');

        expect(deleteSql).toContain('DELETE FROM irt_sheets');
        expect(deleteSql).toContain('WHERE id = ?');
        expect(deleteSql).toContain('sync_failures >= ?');
        expect(db.$executeRaw.mock.calls[0].slice(1)).toEqual([7, MAX_IRT_SYNC_FAILURES]);
        expect(rest.post).toHaveBeenCalledTimes(2);
        expect(rest.post).toHaveBeenCalledWith(
            '/users/@me/channels',
            expect.objectContaining({ body: { recipient_id: user.discord_id } })
        );
        const messageCall = rest.post.mock.calls.find(([url]) => String(url).endsWith('/messages'));

        expect(messageCall).toBeDefined();
        expect(messageCall[0]).toBe('/channels/999999999999999999/messages');
        expect(messageCall[1].body).toEqual({
            content:
                'O Kami perdeu o acesso ao canal onde a ficha "Test Sheet" estava sincronizada, então a sincronização foi desativada. ' +
                'Dê ao Kami permissão para ver o canal e enviar mensagens e envie a ficha novamente para reativar.'
        });

        warn.mockRestore();
    });

    it('perda de acesso abaixo de 5 falhas mantém o vínculo e não envia DM', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: 1 }]);
        rest.patch.mockRejectedValueOnce({ code: 50013, message: 'Missing Permissions' });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$queryRaw).toHaveBeenCalledTimes(2);
        expect(db.$executeRaw).not.toHaveBeenCalled();
        expect(rest.post).not.toHaveBeenCalled();

        warn.mockRestore();
    });

    it('envia uma única DM quando vários vínculos perdem o acesso na mesma execução', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            },
            {
                id: 8,
                sheet_id: 10,
                user_id: 1,
                msg_id: '333333333333333333',
                channel_id: '444444444444444444'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([
                { id: 7, last_synced_at: null },
                { id: 8, last_synced_at: null }
            ])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);
        rest.patch
            .mockRejectedValueOnce({ code: 50001, message: 'Missing Access' })
            .mockRejectedValueOnce({ code: 50013, message: 'Missing Permissions' });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 2, skipped: false });
        expect(db.$executeRaw).toHaveBeenCalledTimes(2);
        const dmChannels = rest.post.mock.calls.filter(([url]) => url === '/users/@me/channels');

        expect(dmChannels).toHaveLength(1);
        const dmMessages = rest.post.mock.calls.filter(([url]) => String(url).endsWith('/messages'));

        expect(dmMessages).toHaveLength(1);
        expect(dmMessages[0][1].body.content).toContain('O Kami perdeu o acesso ao canal onde a ficha "Test Sheet"');

        warn.mockRestore();
    });

    it('não envia DM quando o dono não tem discord_id', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);
        rest.patch.mockRejectedValueOnce({ code: 50001, message: 'Missing Access' });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({
            sheet,
            user: fakeUserRow({ id: 1, discord_id: null }),
            language: 'pt-br'
        });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(rest.post).not.toHaveBeenCalled();

        warn.mockRestore();
    });

    it('não lança nem altera o retorno quando a DM de perda de acesso falha', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);
        rest.patch.mockRejectedValueOnce({ code: 50013, message: 'Missing Permissions' });
        rest.post.mockRejectedValueOnce({ code: 50007, message: 'Cannot send messages to this user' });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(rest.post).toHaveBeenCalledWith(
            '/users/@me/channels',
            expect.objectContaining({ body: { recipient_id: user.discord_id } })
        );
        expect(warn).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ event: 'discord.dm.failed' }));

        warn.mockRestore();
    });

    it('não envia DM quando o vínculo é removido por Unknown Message', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        db.$queryRaw
            .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
            .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);
        rest.patch.mockRejectedValueOnce({ code: 10008, message: 'Unknown Message' });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$executeRaw).toHaveBeenCalledTimes(1);
        expect(rest.post).not.toHaveBeenCalled();

        warn.mockRestore();
    });

    it.each([
        ['Unknown Message', { code: 10008, message: 'Unknown Message' }],
        ['Missing Access', { code: 50001, message: 'Missing Access' }],
        ['Missing Permissions', { code: 50013, message: 'Missing Permissions' }]
    ])(
        'mantém o vínculo e não envia DM quando o contador foi zerado por outra sincronização (%s)',
        async (_label, discordError) => {
            db.irt_sheets.findMany.mockResolvedValue([
                {
                    id: 7,
                    sheet_id: 10,
                    user_id: 1,
                    msg_id: '111111111111111111',
                    channel_id: '222222222222222222'
                }
            ]);
            db.$queryRaw
                .mockResolvedValueOnce([{ id: 7, last_synced_at: null }])
                .mockResolvedValueOnce([{ sync_failures: MAX_IRT_SYNC_FAILURES }]);

            // O banco só remove o vínculo se o contador ainda estiver no limite.
            // O mock reproduz essa regra: sem a condição, a linha seria apagada.
            db.$executeRaw.mockImplementation(async strings => {
                const sql = Array.isArray(strings) ? strings.join('') : String(strings);

                return sql.includes('sync_failures >=') ? 0 : 1;
            });

            rest.patch.mockRejectedValueOnce(discordError);

            const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

            const result = await syncSheet({ sheet, user, language: 'pt-br' });

            expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
            expect(db.$executeRaw).toHaveBeenCalledTimes(1);
            expect(rest.post).not.toHaveBeenCalled();
            expect(warn).toHaveBeenCalledWith(
                expect.stringContaining('the link was kept'),
                expect.objectContaining({
                    event: 'sheet.sync.link_kept',
                    sheet_id: 10,
                    sheet_name: 'Test Sheet',
                    sheet_owner_id: 1,
                    sync_failures: MAX_IRT_SYNC_FAILURES
                })
            );

            warn.mockRestore();
        }
    );

    it('ignora ficha sem vínculo IRT sem renderizar nem logar', async () => {
        db.irt_sheets.findMany.mockResolvedValue([]);
        const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 0, skipped: true });
        expect(rest.patch).not.toHaveBeenCalled();
        expect(sheetSendMock.createSheetRender).not.toHaveBeenCalled();
        expect(info).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
        expect(error).not.toHaveBeenCalled();

        info.mockRestore();
        warn.mockRestore();
        error.mockRestore();
    });

    it('usa pt-br quando o usuário ainda não tem users_config', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);

        await syncSheet({ sheet, user: fakeUserRow({ id: 1, language: undefined }) });

        expect(sheetSendMock.createSheetRender).toHaveBeenCalledWith(expect.anything(), 'pt-br');
    });

    it('desativa o IRT e avisa quando a ficha é complexa demais (limite real)', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        sheetSendMock.createSheetRender.mockImplementation(() => {
            throw new sheetSendMock.SheetTooComplexError('fields', 'too complex', { count: 26, limit: 25 });
        });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 0, skipped: false, deactivated: 1 });
        expect(rest.patch).toHaveBeenCalledWith(
            expect.stringContaining('/channels/222222222222222222/messages/111111111111111111'),
            expect.objectContaining({
                body: expect.objectContaining({ content: 'FICHA COMPLEXA', components: [] })
            })
        );
        expect(db.irt_sheets.deleteMany).toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('Test Sheet'),
            expect.objectContaining({
                event: 'sheet.render.too_complex',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br',
                reason: 'fields',
                count: 26,
                limit: 25,
                deactivated: 1
            })
        );

        warn.mockRestore();
    });

    it('ficha limitada faz PATCH só com embeds e loga sheet.render.limited com contexto', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        sheetSendMock.createSheetRender.mockImplementation(() => ({
            embeds: [{ title: 'embed' }],
            limitations: { truncated: true, reasons: ['motivo A'], totalLength: 123 }
        }));
        const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 1, failed: 0, skipped: false });
        expect(db.irt_sheets.deleteMany).not.toHaveBeenCalled();
        expect(rest.patch).toHaveBeenCalledWith(
            expect.stringContaining('/channels/222222222222222222/messages/111111111111111111'),
            expect.objectContaining({ body: { embeds: [{ title: 'embed' }] } })
        );
        expect(info).toHaveBeenCalledWith(
            expect.stringContaining('Test Sheet'),
            expect.objectContaining({
                event: 'sheet.render.limited',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br',
                reasons: ['motivo A'],
                total_length: 123
            })
        );

        info.mockRestore();
    });

    it('erro interno do renderer loga sheet.render.error, não desativa e retorna failed', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        const boom = new TypeError('boom');
        sheetSendMock.createSheetRender.mockImplementation(() => {
            throw boom;
        });
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(rest.patch).not.toHaveBeenCalled();
        expect(db.irt_sheets.deleteMany).not.toHaveBeenCalled();
        // Nenhum UPDATE de sync_failures (registerPermanentFailure) é executado.
        expect(db.$queryRaw).not.toHaveBeenCalled();
        expect(db.$executeRaw).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(
            boom,
            expect.objectContaining({
                event: 'sheet.render.error',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br'
            })
        );

        error.mockRestore();
    });

    it.each([
        ['400 genérico', { status: 400, message: 'Bad Request' }],
        [
            '50035 sem limite',
            {
                status: 400,
                code: 50035,
                rawError: {
                    code: 50035,
                    message: 'Invalid Form Body',
                    errors: {
                        embeds: {
                            '0': {
                                image: {
                                    url: {
                                        _errors: [
                                            {
                                                code: 'URL_TYPE_INVALID_URL',
                                                message: 'Not a well formed URL.'
                                            }
                                        ]
                                    }
                                }
                            }
                        }
                    }
                }
            }
        ]
    ])('%s não incrementa sync_failures nem desativa vínculo', async (_label, discordError) => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        rest.patch.mockRejectedValueOnce(discordError);
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        expect(db.irt_sheets.deleteMany).not.toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(
            discordError,
            expect.objectContaining({
                event: 'sheet.sync.message_failed',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1
            })
        );

        error.mockRestore();
    });

    it.each([
        ['429', { status: 429, retry_after: 1 }],
        ['5xx', { status: 503, message: 'Service Unavailable' }],
        ['rede', new Error('ECONNRESET')]
    ])('erro transitório (%s) não incrementa nem desativa', async (_label, transientError) => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        rest.patch.mockRejectedValueOnce(transientError);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false });
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        expect(db.irt_sheets.deleteMany).not.toHaveBeenCalled();
    });

    it('50035 de limite do Discord desativa vínculos com aviso e log too_complex api-limit', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        rest.patch.mockRejectedValueOnce({
            status: 400,
            code: 50035,
            rawError: {
                code: 50035,
                message: 'Invalid Form Body',
                errors: {
                    embeds: {
                        '0': {
                            fields: {
                                '0': {
                                    value: {
                                        _errors: [
                                            {
                                                code: 'BASE_TYPE_MAX_LENGTH',
                                                message: 'Must be 1024 or fewer in length.'
                                            }
                                        ]
                                    }
                                }
                            }
                        }
                    }
                }
            }
        });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 0, skipped: false, deactivated: 1 });
        expect(rest.patch).toHaveBeenCalledWith(
            expect.stringContaining('/channels/222222222222222222/messages/111111111111111111'),
            expect.objectContaining({
                body: expect.objectContaining({ content: 'FICHA COMPLEXA', embeds: [], components: [] })
            })
        );
        expect(db.irt_sheets.deleteMany).toHaveBeenCalled();
        expect(db.$queryRaw).toHaveBeenCalledTimes(1);
        const warnCall = warn.mock.calls.find(([, context]) => context?.event === 'sheet.render.too_complex');

        expect(warnCall).toBeDefined();
        expect(warnCall[1]).toEqual(
            expect.objectContaining({
                event: 'sheet.render.too_complex',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br',
                reason: 'api-limit',
                limit: 1024,
                deactivated: 1
            })
        );

        warn.mockRestore();
    });

    it('falha ao desativar vínculos ainda loga sheet.render.too_complex e não cai no catch genérico', async () => {
        db.irt_sheets.findMany.mockResolvedValue([
            {
                id: 7,
                sheet_id: 10,
                user_id: 1,
                msg_id: '111111111111111111',
                channel_id: '222222222222222222'
            }
        ]);
        sheetSendMock.createSheetRender.mockImplementation(() => {
            throw new sheetSendMock.SheetTooComplexError('fields', 'too complex', { count: 26, limit: 25 });
        });
        db.irt_sheets.deleteMany.mockRejectedValueOnce(new Error('db down'));
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 1, skipped: false, deactivated: 0 });
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('failed to deactivate IRT links'),
            expect.objectContaining({
                event: 'sheet.render.too_complex',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br',
                reason: 'fields',
                count: 26,
                limit: 25,
                deactivated: 0
            })
        );
        expect(error).toHaveBeenCalledWith(
            expect.any(Error),
            expect.objectContaining({
                event: 'sheet.sync.deactivate_failed',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br'
            })
        );
        expect(error.mock.calls.some(([, context]) => context?.event === 'sheet.sync.error')).toBe(false);
        expect(db.$queryRaw).not.toHaveBeenCalled();

        warn.mockRestore();
        error.mockRestore();
    });

    it('releitura vazia antes de desativar conta 0 desativados e mantém sheet.render.too_complex', async () => {
        db.irt_sheets.findMany
            .mockResolvedValueOnce([
                {
                    id: 7,
                    sheet_id: 10,
                    user_id: 1,
                    msg_id: '111111111111111111',
                    channel_id: '222222222222222222'
                }
            ])
            .mockResolvedValueOnce([]);
        sheetSendMock.createSheetRender.mockImplementation(() => {
            throw new sheetSendMock.SheetTooComplexError('fields', 'too complex', { count: 26, limit: 25 });
        });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 0, skipped: false, deactivated: 0 });
        expect(db.irt_sheets.deleteMany).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('Test Sheet'),
            expect.objectContaining({
                event: 'sheet.render.too_complex',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br',
                reason: 'fields',
                deactivated: 0
            })
        );

        warn.mockRestore();
    });

    it('falha na releitura antes de desativar usa a lista inicial como fallback', async () => {
        db.irt_sheets.findMany
            .mockResolvedValueOnce([
                {
                    id: 7,
                    sheet_id: 10,
                    user_id: 1,
                    msg_id: '111111111111111111',
                    channel_id: '222222222222222222'
                }
            ])
            .mockRejectedValueOnce(new Error('read failed'));
        sheetSendMock.createSheetRender.mockImplementation(() => {
            throw new sheetSendMock.SheetTooComplexError('fields', 'too complex', { count: 26, limit: 25 });
        });
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);

        const result = await syncSheet({ sheet, user, language: 'pt-br' });

        expect(result).toEqual({ updated: 0, failed: 0, skipped: false, deactivated: 1 });
        expect(db.irt_sheets.deleteMany).toHaveBeenCalled();
        expect(error).toHaveBeenCalledWith(
            expect.any(Error),
            expect.objectContaining({
                event: 'sheet.sync.link_refresh_failed',
                sheet_id: 10,
                sheet_name: 'Test Sheet',
                sheet_owner_id: 1,
                language: 'pt-br'
            })
        );
        expect(warn).toHaveBeenCalledWith(
            expect.stringContaining('Test Sheet'),
            expect.objectContaining({
                event: 'sheet.render.too_complex',
                deactivated: 1
            })
        );

        warn.mockRestore();
        error.mockRestore();
    });
});
