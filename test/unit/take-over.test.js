const { TakeOver } = require('../../src/modules/take-over');

const JOB_ID = 'kami-bot';
const HOST_ID = 'balthasar';
const BASE_TIME = Date.parse('2026-12-13T12:00:00.000Z');

function createConsumer(overrides = {}) {
    const clock = { now: BASE_TIME };
    const events = { active: [], inactive: [] };

    const instance = new TakeOver({
        role: 'secondary',
        jobId: JOB_ID,
        hostId: HOST_ID,
        agentStateUrl: 'http://127.0.0.1:3005',
        token: 'control-token',
        staleAfterMs: 180000,
        bootGraceMs: 60000,
        bootRetryMs: 5000,
        // Modo manual: nada de boot/snapshot automático no construtor.
        autoStart: false,
        fetchImpl: jest.fn().mockRejectedValue(new Error('agent offline')),
        now: () => clock.now,
        sleep: async ms => {
            clock.now += ms;
        },
        onActive: snapshot => events.active.push(snapshot),
        onInactive: snapshot => events.inactive.push(snapshot),
        ...overrides
    });

    return { instance, clock, events };
}

function payload(overrides = {}) {
    return {
        jobId: JOB_ID,
        hostId: HOST_ID,
        localRole: 'secondary',
        dnsTarget: 'primary',
        activeApp: 'secondary',
        activeHostId: HOST_ID,
        isLocalActive: true,
        reason: 'handback',
        stateVersion: '2026-12-13T11:59:00.000Z',
        ...overrides
    };
}

function agentState(state) {
    return {
        ok: true,
        jobId: JOB_ID,
        hostId: HOST_ID,
        state: {
            dnsTarget: 'secondary',
            activeApp: 'secondary',
            activeHostId: HOST_ID,
            stateVersion: '2026-12-13T11:59:00.000Z',
            ready: true,
            reason: 'steady',
            phase: 'active',
            ...state
        }
    };
}

describe('take-over: estado recebido do kami-dns', () => {
    it('fica ativo quando activeApp é o papel local e inativo quando é outro', () => {
        const { instance } = createConsumer();

        expect(instance.isActive()).toBe(false);

        instance.receive(payload({ activeApp: 'primary', stateVersion: '2026-12-13T11:58:00.000Z' }));

        expect(instance.isActive()).toBe(false);
        expect(instance.activeApp).toBe('primary');

        instance.receive(payload({ activeApp: 'secondary' }));

        expect(instance.isActive()).toBe(true);
        expect(instance.activeApp).toBe('secondary');
    });

    it('trata versão igual como heartbeat: não muda o snapshot e atualiza receivedAt', () => {
        const { instance, clock } = createConsumer();
        const first = instance.receive(payload());

        expect(first).toMatchObject({ ok: true, applied: true, reason: 'accepted' });

        const snapshotBefore = instance.snapshot;
        const receivedBefore = instance.receivedAt;

        clock.now += 30000;

        const beat = instance.receive(payload());

        expect(beat).toEqual({
            ok: true,
            applied: false,
            reason: 'heartbeat',
            stateVersion: '2026-12-13T11:59:00.000Z'
        });
        expect(instance.snapshot).toBe(snapshotBefore);
        expect(instance.receivedAt).toBe(receivedBefore + 30000);
    });

    it('ignora versão mais antiga que a atual', () => {
        const { instance } = createConsumer();

        instance.receive(payload());
        const result = instance.receive(payload({ activeApp: 'primary', stateVersion: '2026-12-13T11:58:00.000Z' }));

        expect(result).toMatchObject({ ok: true, applied: false, reason: 'older_version' });
        expect(instance.activeApp).toBe('secondary');
    });

    it('aplica versão mais nova e dispara a transição uma única vez', () => {
        const { instance, events } = createConsumer();

        instance.receive(payload());

        expect(events.active).toHaveLength(1);
        expect(events.inactive).toHaveLength(0);

        const result = instance.receive(
            payload({ activeApp: 'primary', reason: 'handback', stateVersion: '2026-12-13T12:00:00.000Z' })
        );

        expect(result).toMatchObject({ ok: true, applied: true, reason: 'accepted' });
        expect(instance.isActive()).toBe(false);
        expect(events.inactive).toHaveLength(1);

        instance.receive(payload({ activeApp: 'primary', stateVersion: '2026-12-13T12:01:00.000Z' }));

        expect(events.inactive).toHaveLength(1);
    });

    it('rejeita job, papel e host divergentes com 409', () => {
        const { instance } = createConsumer();

        expect(instance.receive(payload({ jobId: 'outro-job' }))).toEqual({
            ok: false,
            status: 409,
            error: 'job_mismatch'
        });
        expect(instance.receive(payload({ localRole: 'primary' }))).toEqual({
            ok: false,
            status: 409,
            error: 'role_mismatch'
        });
        expect(instance.receive(payload({ hostId: 'melchior' }))).toEqual({
            ok: false,
            status: 409,
            error: 'host_mismatch'
        });
        expect(instance.snapshot).toBeNull();
    });

    it('rejeita stateVersion inválida ou muito no futuro com 400', () => {
        const { instance } = createConsumer();

        expect(instance.receive(payload({ stateVersion: 'agora' }))).toEqual({
            ok: false,
            status: 400,
            error: 'invalid_state_version'
        });
        expect(instance.receive(payload({ stateVersion: '2026-12-13T12:10:00.000Z' }))).toEqual({
            ok: false,
            status: 400,
            error: 'invalid_state_version'
        });
    });

    it('rejeita activeApp ausente com 400 e aceita activeApp null', () => {
        const { instance, events } = createConsumer();
        const withoutActiveApp = payload();

        delete withoutActiveApp.activeApp;

        expect(instance.receive(withoutActiveApp)).toEqual({
            ok: false,
            status: 400,
            error: 'invalid_active_app'
        });

        instance.receive(payload());

        expect(instance.isActive()).toBe(true);

        const result = instance.receive(payload({ activeApp: null, stateVersion: '2026-12-13T12:00:00.000Z' }));

        expect(result).toMatchObject({ ok: true, applied: true });
        expect(instance.isActive()).toBe(false);
        expect(instance.activeApp).toBeNull();
        expect(events.inactive).toHaveLength(1);
    });

    it('rejeita activeHostId e reason que não sejam texto curto', () => {
        const { instance } = createConsumer();

        expect(instance.receive(payload({ activeHostId: { host: 'melchior' } }))).toEqual({
            ok: false,
            status: 400,
            error: 'invalid_active_host_id'
        });

        expect(instance.receive(payload({ reason: ['handback'] }))).toEqual({
            ok: false,
            status: 400,
            error: 'invalid_reason'
        });

        expect(instance.receive(payload({ reason: 'x'.repeat(201) }))).toEqual({
            ok: false,
            status: 400,
            error: 'invalid_reason'
        });
    });

    it('aceita a primeira versão real mesmo sendo anterior ao fallback sintético', async () => {
        const { instance, events } = createConsumer({
            role: 'primary',
            hostId: 'melchior',
            bootGraceMs: 0
        });

        await instance.start();

        expect(instance.snapshot.source).toBe('boot_fallback');
        expect(instance.isActive()).toBe(true);
        expect(events.active).toHaveLength(1);

        const result = instance.receive({
            jobId: JOB_ID,
            hostId: 'melchior',
            localRole: 'primary',
            dnsTarget: 'primary',
            activeApp: 'primary',
            activeHostId: 'melchior',
            isLocalActive: true,
            reason: 'boot_no_state',
            stateVersion: '2026-12-13T11:00:00.000Z'
        });

        expect(result).toMatchObject({ ok: true, applied: true, reason: 'accepted' });
        expect(instance.snapshot.source).toBe('agent');
        expect(instance.stateVersion).toBe('2026-12-13T11:00:00.000Z');
        expect(events.active).toHaveLength(1);
    });
});

describe('take-over: staleness', () => {
    it('marca stale sem desativar e limpa no próximo push', () => {
        const { instance, clock } = createConsumer({ staleAfterMs: 1000 });

        instance.receive(payload());

        expect(instance.stale).toBe(false);

        clock.now += 1001;

        expect(instance.checkStaleness()).toBe(true);
        expect(instance.stale).toBe(true);
        expect(instance.isActive()).toBe(true);

        const beat = instance.receive(payload());

        expect(beat.reason).toBe('heartbeat');
        expect(instance.stale).toBe(false);
    });

    it('não marca stale dentro da janela', () => {
        const { instance, clock } = createConsumer({ staleAfterMs: 1000 });

        instance.receive(payload());
        clock.now += 900;

        expect(instance.checkStaleness()).toBe(false);
        expect(instance.stale).toBe(false);
    });
});

describe('take-over: boot', () => {
    it('aplica o estado do agente quando ready com activeApp definido', async () => {
        const fetchImpl = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => agentState()
        });
        const { instance, events } = createConsumer({ fetchImpl });

        await instance.start();

        expect(fetchImpl).toHaveBeenCalledWith('http://127.0.0.1:3005/jobs/kami-bot/state', expect.anything());
        expect(instance.snapshot).toMatchObject({ source: 'agent', activeApp: 'secondary', reason: 'steady' });
        expect(instance.isActive()).toBe(true);
        expect(events.active).toHaveLength(1);
    });

    it('sobe como ativo no primary e passivo no secondary quando o agente não responde', async () => {
        const primary = createConsumer({ role: 'primary', hostId: 'melchior', bootGraceMs: 10000 });

        await primary.instance.start();

        expect(primary.instance.isActive()).toBe(true);
        expect(primary.instance.snapshot).toMatchObject({
            source: 'boot_fallback',
            reason: 'boot_fallback',
            activeApp: 'primary'
        });

        const secondary = createConsumer({ bootGraceMs: 10000 });

        await secondary.instance.start();

        expect(secondary.instance.isActive()).toBe(false);
        expect(secondary.instance.snapshot).toBeNull();
        expect(secondary.events.inactive).toHaveLength(0);
    });

    it('primary assume com activeApp null vindo do agente', async () => {
        const fetchImpl = jest.fn().mockResolvedValue({
            ok: true,
            json: async () => agentState({ activeApp: null, ready: true, reason: 'boot' })
        });
        const { instance } = createConsumer({ role: 'primary', hostId: 'melchior', fetchImpl });

        await instance.start();

        expect(instance.isActive()).toBe(true);
        expect(instance.snapshot).toMatchObject({ source: 'boot_fallback', reason: 'boot_no_state' });
    });

    it('um push durante o boot resolve o ciclo sem fallback', async () => {
        let instance;
        const fetchImpl = jest.fn(async () => {
            instance.receive(payload());
            return { ok: false, json: async () => null };
        });

        const consumer = createConsumer({ fetchImpl });

        instance = consumer.instance;

        await instance.start();

        expect(instance.snapshot.source).toBe('agent');
        expect(instance.isActive()).toBe(true);
        expect(fetchImpl).toHaveBeenCalledTimes(1);
    });
});
