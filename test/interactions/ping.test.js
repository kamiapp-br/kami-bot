const { InteractionResponseType } = require('discord-interactions');
const request = require('supertest');

const { buildPingInteraction, postSignedInteraction, waitAppReady } = require('../helpers/interaction-factory');

// Mocks em test/mocks/{rest,database}.ts (com factory:
// evita o erro de variáveis out-of-scope no hoist do jest.mock).
jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const appModule = require('../../src/app');
const app = appModule.default;
const { ready } = appModule;
const db = require('../../src/configs/database').default;
const { fakeUserRow, setupDefaultDbMocks, setupDefaultRestMocks } = require('../helpers/mock-factories');
const rest = require('../../src/configs/rest').default;

const mockDb = db;
const mockRest = rest;

beforeAll(async () => {
    setupDefaultRestMocks(mockRest);
    setupDefaultDbMocks(mockDb);
    mockDb.users.findUnique.mockResolvedValue(fakeUserRow());
    mockDb.users.update.mockResolvedValue(fakeUserRow());
    await waitAppReady();
    await ready;
});

describe('PING (HTTP puro, sem chamada externa)', () => {
    it('responde PONG para interação assinada', async () => {
        const interaction = buildPingInteraction();

        const res = await postSignedInteraction(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ type: InteractionResponseType.PONG });
    });

    it('responde PONG para o payload mínimo real do Discord (sem user/guild)', async () => {
        const interaction = buildPingInteraction({ minimal: true });

        const res = await postSignedInteraction(app, interaction);

        expect(res.status).toBe(200);
        expect(res.body).toEqual({ type: InteractionResponseType.PONG });
    });

    it('rejeita interação assinada com timestamp antigo (anti-replay)', async () => {
        const oldTimestamp = (Math.floor(Date.now() / 1000) - 3600).toString();
        const interaction = buildPingInteraction();

        const res = await postSignedInteraction(app, interaction, { timestamp: oldTimestamp });

        expect(res.status).toBe(401);
    });
});

describe('Autenticação das rotas internas (API_TOKEN)', () => {
    it('não exige token no /health/ping', async () => {
        const semToken = await request(app).get('/health/ping');

        expect(semToken.status).toBe(200);
        expect(semToken.body.pong).toBe(true);

        const tokenErrado = await request(app).get('/health/ping').set('Authorization', 'token-errado');

        expect(tokenErrado.status).toBe(200);
    });

    it('expõe o /health sem token com o hostId e o papel local', async () => {
        const res = await request(app).get('/health');

        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toMatchObject({
            ok: true,
            hostId: 'melchior',
            role: 'primary',
            activeApp: 'primary',
            isLocalActive: true,
            stale: false
        });
        expect(typeof res.body.timestamp).toBe('number');

        const comTokenErrado = await request(app).get('/health').set('Authorization', 'token-errado');

        expect(comTokenErrado.status).toBe(200);

        const comBarraFinal = await request(app).get('/health/');

        expect(comBarraFinal.status).toBe(200);
        expect(comBarraFinal.body.hostId).toBe('melchior');
    });

    it('continua exigindo token no /health/status', async () => {
        const semToken = await request(app).get('/health/status');

        expect(semToken.status).toBe(403);

        const tokenErrado = await request(app).get('/health/status').set('Authorization', 'token-errado');

        expect(tokenErrado.status).toBe(403);

        mockDb.$queryRaw.mockResolvedValueOnce([{ ok: true }]);

        const ok = await request(app).get('/health/status').set('Authorization', process.env.API_TOKEN);

        expect(ok.status).toBe(200);
        expect(ok.body).toMatchObject({ status: 'healthy', db: 'ok' });
    });
});
