// Testes unitários do fallback ephemeral global do Interaction.
jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const {
    InteractionResponseFlags,
    InteractionResponseType
} = require('discord-interactions');
const { Routes } = require('discord-api-types/v10');
const { Interaction } = require('../../src/resources/utils/interaction-handler');
const rest = require('../../src/configs/rest').default;
const { buildCommandInteraction, buildComponentInteraction } = require('../helpers/interaction-factory');

function createInteraction(payload) {
    const res = { json: jest.fn() };
    return { int: new Interaction(payload, res), res };
}

describe('Interaction fallback ephemeral', () => {
    beforeEach(() => {
        rest.patch.mockClear();
        rest.post.mockClear();
        rest.patch.mockResolvedValue({ id: '999999999999999999' });
        rest.post.mockResolvedValue({ id: '999999999999999999' });
    });

    describe('acknowledge', () => {
        it('sem fallback: acknowledge(false) não envia flags', async () => {
            const { int, res } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            expect(int.isEphemeralFallbackEnabled()).toBe(false);

            await int.acknowledge(false);

            expect(res.json).toHaveBeenCalledWith({
                type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
                data: { flags: undefined }
            });
        });

        it('sem fallback: acknowledge(true) mantém o ephemeral secreto', async () => {
            const { int, res } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            await int.acknowledge(true);

            expect(res.json).toHaveBeenCalledWith({
                type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
                data: { flags: InteractionResponseFlags.EPHEMERAL }
            });
        });

        it('com fallback: força EPHEMERAL mesmo quando o comando não é secreto', async () => {
            const { int, res } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            int.enableEphemeralFallback('AVISO');

            expect(int.isEphemeralFallbackEnabled()).toBe(true);

            await int.acknowledge(false);

            expect(res.json).toHaveBeenCalledWith({
                type: InteractionResponseType.DEFERRED_CHANNEL_MESSAGE_WITH_SOURCE,
                data: { flags: InteractionResponseFlags.EPHEMERAL }
            });
        });

        it('com fallback: ação $a$ continua respondendo DEFERRED_UPDATE_MESSAGE sem flags', async () => {
            const { int, res } = createInteraction(
                buildComponentInteraction({ componentId: '$a$acao|arg' })
            );

            int.enableEphemeralFallback('AVISO');

            await int.acknowledge();

            expect(res.json).toHaveBeenCalledWith({
                type: InteractionResponseType.DEFERRED_UPDATE_MESSAGE
            });
        });
    });

    describe('reply', () => {
        it('anexa o aviso ao conteúdo, preserva embeds e não muta os dados originais', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            int.enableEphemeralFallback('AVISO');
            const data = { content: 'TEXTO', embeds: [{ title: 'Embed' }] };
            const snapshot = JSON.parse(JSON.stringify(data));

            const result = await int.reply(data);

            expect(result).toEqual({ id: '999999999999999999' });
            expect(rest.patch).toHaveBeenCalledWith(
                Routes.webhookMessage(int.application_id, int.token, '@original'),
                {
                    body: { content: 'TEXTO\n\nAVISO', embeds: [{ title: 'Embed' }] },
                    headers: { 'Content-Type': 'application/json' }
                }
            );
            expect(data).toEqual(snapshot);
        });

        it('sem content no reply: usa apenas o aviso', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            int.enableEphemeralFallback('AVISO');

            await int.reply({ content: '', embeds: [{ title: 'Embed' }] });

            expect(rest.patch.mock.calls[0][1].body).toEqual({
                content: 'AVISO',
                embeds: [{ title: 'Embed' }]
            });
        });

        it('não duplica o aviso quando o conteúdo já o contém', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            int.enableEphemeralFallback('AVISO');

            await int.reply({ content: 'TEXTO\n\nAVISO' });

            expect(rest.patch.mock.calls[0][1].body).toEqual({ content: 'TEXTO\n\nAVISO' });
        });

        it('no limite exato de 2000 caracteres mantém o conteúdo inteiro', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));
            const notice = 'AVISO';
            const content = 'A'.repeat(2000 - 2 - notice.length);

            int.enableEphemeralFallback(notice);

            await int.reply({ content });

            expect(rest.patch.mock.calls[0][1].body.content).toBe(`${content}\n\n${notice}`);
            expect(rest.patch.mock.calls[0][1].body.content).toHaveLength(2000);
        });

        it('acima de 2000 caracteres trunca só o conteúdo original e preserva o aviso inteiro', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));
            const notice = 'AVISO';
            const content = 'A'.repeat(2000);
            const data = { content };

            int.enableEphemeralFallback(notice);

            await int.reply(data);

            const body = rest.patch.mock.calls[0][1].body;

            expect(body.content).toBe(`${'A'.repeat(2000 - 2 - notice.length)}\n\n${notice}`);
            expect(body.content).toHaveLength(2000);
            expect(data.content).toBe(content);
        });
    });

    describe('followUp', () => {
        it('com fallback: adiciona EPHEMERAL preservando flags existentes sem mutar os dados', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));
            const data = { content: 'SEGUIMENTO', flags: 4096 };

            int.enableEphemeralFallback('AVISO');

            await int.followUp(data);

            expect(rest.post).toHaveBeenCalledWith(`/webhooks/${int.application_id}/${int.token}`, {
                body: { content: 'SEGUIMENTO', flags: 4096 | InteractionResponseFlags.EPHEMERAL },
                headers: { 'Content-Type': 'application/json' }
            });
            expect(data.flags).toBe(4096);
        });

        it('com fallback: sem flags no payload envia apenas EPHEMERAL', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            int.enableEphemeralFallback('AVISO');

            await int.followUp({ content: 'SEGUIMENTO' });

            expect(rest.post.mock.calls[0][1].body).toEqual({
                content: 'SEGUIMENTO',
                flags: InteractionResponseFlags.EPHEMERAL
            });
        });

        it('sem fallback: mantém as flags originais e não inventa flags', async () => {
            const { int } = createInteraction(buildCommandInteraction({ name: 'roll' }));

            await int.followUp({ content: 'SEGUIMENTO', flags: 4096 });
            await int.followUp({ content: 'SEGUIMENTO' });

            expect(rest.post.mock.calls[0][1].body).toEqual({ content: 'SEGUIMENTO', flags: 4096 });
            expect(rest.post.mock.calls[1][1].body).toEqual({ content: 'SEGUIMENTO' });
        });
    });
});
