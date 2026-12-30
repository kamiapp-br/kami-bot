const { InteractionResponseFlags, InteractionResponseType } = require('discord-interactions');
const { PermissionFlagsBits } = require('discord-api-types/v10');

jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const appModule = require('../../src/app');
const app = appModule.default;
const { ready } = appModule;
const rest = require('../../src/configs/rest').default;
const db = require('../../src/configs/database').default;
const logger = require('../../src/configs/logger').default;
const commands = require('../../src/commands').default;
const { localization } = require('../../src/resources/localization');
const { lastWebhookBody, setupDefaultDbMocks, setupDefaultRestMocks } = require('../helpers/mock-factories');
const {
    buildCommandInteraction,
    buildComponentInteraction,
    postCommandAndWaitReply,
    waitAppReady
} = require('../helpers/interaction-factory');

const VIEW_ONLY = PermissionFlagsBits.ViewChannel.toString();
const SEND_ONLY = PermissionFlagsBits.SendMessages.toString();
const ADMINISTRATOR = PermissionFlagsBits.Administrator.toString();
const WARNING = localization('pt-br', 'cmd-interaction|missing-send-permission-warning');

beforeAll(async () => {
    await waitAppReady();
    await ready;
});

beforeEach(() => {
    setupDefaultRestMocks(rest);
    setupDefaultDbMocks(db);
});

describe('canal sem permissão de envio em comandos', () => {
    it('sem SendMessages: força ephemeral e anexa o aviso ao conteúdo final', async () => {
        const interaction = buildCommandInteraction({
            name: 'roll',
            options: [{ name: 'dice', type: 3, value: 'invalido' }],
            appPermissions: VIEW_ONLY
        });
        const info = jest.spyOn(logger, 'info').mockImplementation(() => undefined);

        try {
            const res = await postCommandAndWaitReply(app, interaction);

            expect(res.status).toBe(200);
            expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
            expect(res.body.data.flags).toBe(InteractionResponseFlags.EPHEMERAL);

            const invalidDice = localization('pt-br', 'roll|invalid-dice');
            expect(lastWebhookBody(rest).content).toBe(`${invalidDice}\n\n${WARNING}`);

            expect(info).toHaveBeenCalledWith(
                expect.stringContaining('forcing ephemeral command response'),
                expect.objectContaining({
                    event: 'discord.command.missing_channel_permission',
                    action: 'roll',
                    channel_id: interaction.channel_id,
                    guild_id: interaction.guild_id
                })
            );
        } finally {
            info.mockRestore();
        }
    });

    it('sem ViewChannel: força ephemeral e o aviso vira o conteúdo quando o reply não tem texto', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'links',
                appPermissions: SEND_ONLY
            })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(res.body.data.flags).toBe(InteractionResponseFlags.EPHEMERAL);

        const body = lastWebhookBody(rest);
        expect(body.content).toBe(WARNING);
        expect(body.embeds).toHaveLength(1);
    });

    it('com Administrator: não força ephemeral nem anexa aviso', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'links', appPermissions: ADMINISTRATOR })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(res.body.data.flags).toBeUndefined();
        expect(lastWebhookBody(rest).content).toBeUndefined();
    });

    it('com permissões completas (default da factory): não força ephemeral nem anexa aviso', async () => {
        const res = await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'links' }));

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(res.body.data.flags).toBeUndefined();
        expect(lastWebhookBody(rest).content).toBeUndefined();
    });

    it('instalação apenas no usuário em guild: não força ephemeral nem anexa aviso', async () => {
        const interaction = buildCommandInteraction({ name: 'links', appPermissions: '0' });
        interaction.authorizing_integration_owners = { 1: interaction.member.user.id };

        const res = await postCommandAndWaitReply(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(res.body.data.flags).toBeUndefined();
        expect(lastWebhookBody(rest).content).toBeUndefined();
    });

    it('em DM: não força ephemeral nem anexa aviso', async () => {
        const res = await postCommandAndWaitReply(app, buildCommandInteraction({ name: 'links', inDM: true }));

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(res.body.data.flags).toBeUndefined();
        expect(lastWebhookBody(rest).content).toBeUndefined();
    });

    it('sem authorizing_integration_owners em guild: assume instalação no servidor e aplica o fallback', async () => {
        const interaction = buildCommandInteraction({ name: 'links', appPermissions: SEND_ONLY });

        delete interaction.authorizing_integration_owners;

        const res = await postCommandAndWaitReply(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body.data.flags).toBe(InteractionResponseFlags.EPHEMERAL);
        expect(lastWebhookBody(rest).content).toBe(WARNING);
    });

    it('comando inexistente em canal sem permissão: rejeição não recebe o aviso do fallback', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({ name: 'comando_inexistente', appPermissions: VIEW_ONLY })
        );

        expect(res.status).toBe(200);
        expect(lastWebhookBody(rest).content).toBe(localization('pt-br', 'cmd-interaction|command-not-found'));
    });

    it('rejeição de comando owner-only em canal sem permissão: não recebe o aviso do fallback', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildCommandInteraction({
                name: 'answer',
                userId: '999999999999999999',
                appPermissions: VIEW_ONLY
            })
        );

        expect(res.status).toBe(200);
        expect(lastWebhookBody(rest).content).toBe(localization('pt-br', 'cmd-interaction|owner-only'));
    });

    it('erro do comando em canal sem permissão: reply de erro também recebe o aviso', async () => {
        commands.set('__test_missing_permission_throw', {
            commandNames: {
                'en-us': '__test_missing_permission_throw',
                'pt-br': '__test_missing_permission_throw'
            },
            category: 0,
            run: async () => {
                throw new Error('falha proposital');
            }
        });
        const error = jest.spyOn(logger, 'error').mockImplementation(() => undefined);

        try {
            const res = await postCommandAndWaitReply(
                app,
                buildCommandInteraction({ name: '__test_missing_permission_throw', appPermissions: VIEW_ONLY })
            );

            expect(res.status).toBe(200);
            expect(res.body.data.flags).toBe(InteractionResponseFlags.EPHEMERAL);
            expect(lastWebhookBody(rest).content).toBe(
                `${localization('pt-br', 'cmd-interaction|command-error')}\n\n${WARNING}`
            );
            expect(error).toHaveBeenCalledWith(
                expect.any(Error),
                expect.objectContaining({ event: 'discord.command.error', action: '__test_missing_permission_throw' })
            );
        } finally {
            error.mockRestore();
            commands.delete('__test_missing_permission_throw');
        }
    });

    it('componente em canal sem permissão: não força ephemeral nem anexa aviso', async () => {
        const res = await postCommandAndWaitReply(
            app,
            buildComponentInteraction({ componentId: 'roll-again|1d20', appPermissions: VIEW_ONLY })
        );

        expect(res.status).toBe(200);
        expect(res.body.type).toBe(InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE);
        expect(res.body.data.flags).toBeUndefined();

        const body = lastWebhookBody(rest);
        expect(body.embeds).toHaveLength(1);
        expect(body.content ?? '').not.toContain(WARNING);
    });
});
