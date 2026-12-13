const request = require('supertest');

jest.mock('../../src/configs/rest', () => require('../mocks/rest'));
jest.mock('../../src/configs/database', () => require('../mocks/database'));

const appModule = require('../../src/app');
const db = require('../../src/configs/database').default;
const rest = require('../../src/configs/rest').default;
const { setupDefaultDbMocks, setupDefaultRestMocks } = require('../helpers/mock-factories');
const { waitAppReady } = require('../helpers/interaction-factory');

const app = appModule.default;
const CONTROL_TOKEN = 'control-token';
const ENDPOINT = '/internal/failover-state';
const { isLoopbackAddress } = require('../../src/routes/internal.route');

function payload(overrides = {}) {
    return {
        jobId: 'kami-bot',
        hostId: 'melchior',
        localRole: 'primary',
        dnsTarget: 'primary',
        activeApp: 'primary',
        activeHostId: 'melchior',
        isLocalActive: true,
        reason: 'steady',
        stateVersion: new Date().toISOString(),
        ...overrides
    };
}

beforeAll(async () => {
    setupDefaultRestMocks(rest);
    setupDefaultDbMocks(db);
    await waitAppReady();
    await appModule.ready;
});

describe('POST /internal/failover-state (controle do kami-dns)', () => {
    it('aceita apenas endereços de loopback', () => {
        expect(isLoopbackAddress('127.0.0.1')).toBe(true);
        expect(isLoopbackAddress('::1')).toBe(true);
        expect(isLoopbackAddress('::ffff:127.0.0.1')).toBe(true);
        expect(isLoopbackAddress('10.0.0.2')).toBe(false);
        expect(isLoopbackAddress('100.64.155.11')).toBe(false);
        expect(isLoopbackAddress(undefined)).toBe(false);
    });

    it('rejeita requisição encaminhada por proxy mesmo chegando em loopback', async () => {
        const res = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .set('X-Forwarded-For', '203.0.113.10')
            .send(payload());

        expect(res.status).toBe(403);
        expect(res.body).toEqual({ ok: false, error: 'proxied_request' });
    });

    it('rejeita requisição sem token ou com token errado', async () => {
        const semToken = await request(app).post(ENDPOINT).send(payload());

        expect(semToken.status).toBe(401);
        expect(semToken.body).toEqual({ ok: false, error: 'unauthorized' });

        const tokenErrado = await request(app)
            .post(ENDPOINT)
            .set('Authorization', 'Bearer token-errado')
            .send(payload());

        expect(tokenErrado.status).toBe(401);
        expect(tokenErrado.body).toEqual({ ok: false, error: 'unauthorized' });
    });

    it('rejeita payload inválido com 400', async () => {
        const res = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .send(payload({ stateVersion: 'agora' }));

        expect(res.status).toBe(400);
        expect(res.body).toEqual({ ok: false, error: 'invalid_state_version' });
    });

    it('rejeita job e papel divergentes com 409', async () => {
        const jobErrado = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .send(payload({ jobId: 'outro-job' }));

        expect(jobErrado.status).toBe(409);
        expect(jobErrado.body).toEqual({ ok: false, error: 'job_mismatch' });

        const papelErrado = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .send(payload({ localRole: 'secondary' }));

        expect(papelErrado.status).toBe(409);
        expect(papelErrado.body).toEqual({ ok: false, error: 'role_mismatch' });

        const hostErrado = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .send(payload({ hostId: 'melchior-2' }));

        expect(hostErrado.status).toBe(409);
        expect(hostErrado.body).toEqual({ ok: false, error: 'host_mismatch' });
    });

    it('aplica o estado e devolve no GET de diagnóstico', async () => {
        const stateVersion = new Date().toISOString();
        const res = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .send(payload({ stateVersion, reason: 'steady' }));

        expect(res.status).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ ok: true, applied: true, reason: 'accepted', stateVersion });

        const diagnostic = await request(app).get(ENDPOINT).set('Authorization', `Bearer ${CONTROL_TOKEN}`);

        expect(diagnostic.status).toBe(200);
        expect(diagnostic.headers['cache-control']).toBe('no-store');
        expect(diagnostic.body).toMatchObject({
            ok: true,
            stale: false,
            state: {
                activeApp: 'primary',
                activeHostId: 'melchior',
                reason: 'steady',
                stateVersion,
                source: 'agent'
            }
        });
        expect(typeof diagnostic.body.receivedAt).toBe('number');

        const heartbeat = await request(app)
            .post(ENDPOINT)
            .set('Authorization', `Bearer ${CONTROL_TOKEN}`)
            .send(payload({ stateVersion, reason: 'steady' }));

        expect(heartbeat.status).toBe(200);
        expect(heartbeat.body).toEqual({ ok: true, applied: false, reason: 'heartbeat', stateVersion });
    });

    it('exige token também no GET de diagnóstico', async () => {
        const semToken = await request(app).get(ENDPOINT);

        expect(semToken.status).toBe(401);
        expect(semToken.body).toEqual({ ok: false, error: 'unauthorized' });
    });
});
