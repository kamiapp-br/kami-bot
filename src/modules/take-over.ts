import { ActivityType } from 'discord.js';
import config from '../configs/config';
import logger from '../configs/logger';
import { isInstanceRole, type InstanceRole } from '../types/instance';
import botPresence from './bot-presence';
import botStatus from './bot-status';

/**
 * Consumidor do estado publicado pelo agente kami-dns.
 *
 * O bot não decide mais failover: o agente é a fonte da verdade e envia o
 * estado por push (`POST /internal/failover-state`). A presença, o status e o
 * sync de IRT seguem `activeApp === INSTANCE_TYPE`.
 */

const DEFAULT_JOB_ID = 'kami-bot';
const DEFAULT_AGENT_STATE_URL = 'http://127.0.0.1:3005';
const DEFAULT_STALE_AFTER_MS = 180_000;
const DEFAULT_BOOT_GRACE_MS = 60_000;
const DEFAULT_BOOT_RETRY_MS = 5_000;
const BOOT_REQUEST_TIMEOUT_MS = 3_000;
/** Tolerância para relógios levemente adiantados no `stateVersion` do agente. */
const STATE_VERSION_FUTURE_TOLERANCE_MS = 5 * 60_000;
const MIN_STALE_CHECK_INTERVAL_MS = 5_000;
const MAX_STALE_CHECK_INTERVAL_MS = 60_000;
const MAX_CONTROL_TEXT_LENGTH = 200;

const CONTINGENCY_PRESENCE = {
    status: 'dnd' as const,
    activities: [{ name: 'Instabilidade Detectada', type: ActivityType.Playing }]
};

const defaultSleep = (timeoutMs: number) => new Promise<void>(resolve => setTimeout(resolve, timeoutMs));

export type FailoverSource = 'agent' | 'boot_fallback';

export interface FailoverSnapshot {
    dnsTarget: InstanceRole | null;
    activeApp: InstanceRole | null;
    activeHostId: string | null;
    reason: string | null;
    stateVersion: string;
    source: FailoverSource;
}

export interface FailoverPushPayload {
    jobId?: string;
    hostId?: string;
    localRole?: string;
    dnsTarget?: InstanceRole | null;
    activeApp?: InstanceRole | null;
    activeHostId?: string | null;
    /** Presente no contrato do agente, mas nunca confiado: derive de `activeApp`. */
    isLocalActive?: boolean;
    reason?: string | null;
    stateVersion?: string;
}

export type ReceiveResult =
    | { ok: true; applied: boolean; reason: 'accepted' | 'heartbeat' | 'older_version'; stateVersion: string }
    | { ok: false; status: 400 | 409; error: string };

type FetchResponseLike = { ok: boolean; status?: number; json: () => Promise<unknown> };
type FetchLike = (url: string, init?: RequestInit) => Promise<FetchResponseLike>;

interface AgentState {
    ready: boolean;
    dnsTarget: InstanceRole | null;
    activeApp: InstanceRole | null;
    activeHostId: string | null;
    reason: string | null;
    stateVersion: string;
}

export interface TakeOverOptions {
    role?: InstanceRole;
    jobId?: string;
    hostId?: string;
    agentStateUrl?: string;
    token?: string;
    staleAfterMs?: number;
    bootGraceMs?: number;
    bootRetryMs?: number;
    bootRequestTimeoutMs?: number;
    fetchImpl?: FetchLike;
    now?: () => number;
    sleep?: (timeoutMs: number) => Promise<void>;
    onActive?: (snapshot: FailoverSnapshot) => void;
    onInactive?: (snapshot: FailoverSnapshot) => void;
    log?: Logger;
    /** Liga o boot automático no construtor (default: NODE_ENV === 'production'). */
    autoStart?: boolean;
}

function parseStateVersion(value: unknown): number | null {
    if (typeof value !== 'string' || value.trim() === '') {
        return null;
    }

    const time = Date.parse(value);

    return Number.isFinite(time) ? time : null;
}

function asRoleOrNull(value: unknown): InstanceRole | null {
    return isInstanceRole(value) ? value : null;
}

function readOptionalText(value: unknown): { ok: true; value: string | null } | { ok: false } {
    if (value === undefined || value === null) {
        return { ok: true, value: null };
    }

    if (typeof value !== 'string' || value.length > MAX_CONTROL_TEXT_LENGTH) {
        return { ok: false };
    }

    const trimmed = value.trim();

    return { ok: true, value: trimmed === '' ? null : trimmed };
}

function capitalizedRole(role: InstanceRole): string {
    return role.charAt(0).toUpperCase() + role.slice(1);
}

export class TakeOver {
    private readonly role: InstanceRole;
    private readonly jobId: string;
    private readonly hostId?: string;
    private readonly agentStateUrl: string;
    /** Token exigido pela rota `/internal/failover-state` (vem do ambiente). */
    public readonly controlToken?: string;
    private readonly staleAfterMs: number;
    private readonly bootGraceMs: number;
    private readonly bootRetryMs: number;
    private readonly bootRequestTimeoutMs: number;
    private readonly fetchImpl: FetchLike;
    private readonly now: () => number;
    private readonly sleep: (timeoutMs: number) => Promise<void>;
    private readonly onActiveHandler: (snapshot: FailoverSnapshot) => void;
    private readonly onInactiveHandler: (snapshot: FailoverSnapshot) => void;
    private readonly log: Logger;

    private current: FailoverSnapshot | null = null;
    private lastReceivedAt: number | null = null;
    private staleState = false;
    private started = false;
    private stopped = false;
    private staleTimer: NodeJS.Timeout | null = null;

    constructor(options: TakeOverOptions = {}) {
        this.role = options.role ?? config.INSTANCE_TYPE;
        this.jobId = options.jobId?.trim() || config.KAMI_DNS_JOB_ID || DEFAULT_JOB_ID;
        this.hostId = options.hostId?.trim() || config.HOST_ID || undefined;
        this.agentStateUrl =
            options.agentStateUrl?.trim().replace(/\/+$/, '') ||
            config.KAMI_DNS_AGENT_STATE_URL ||
            DEFAULT_AGENT_STATE_URL;
        this.controlToken = options.token?.trim() || config.KAMI_DNS_CONTROL_TOKEN || undefined;
        this.staleAfterMs = options.staleAfterMs ?? config.KAMI_DNS_STATE_STALE_MS ?? DEFAULT_STALE_AFTER_MS;
        this.bootGraceMs = options.bootGraceMs ?? config.KAMI_DNS_BOOT_GRACE_MS ?? DEFAULT_BOOT_GRACE_MS;
        this.bootRetryMs = options.bootRetryMs ?? DEFAULT_BOOT_RETRY_MS;
        this.bootRequestTimeoutMs = options.bootRequestTimeoutMs ?? BOOT_REQUEST_TIMEOUT_MS;
        this.fetchImpl = options.fetchImpl ?? fetch;
        this.now = options.now ?? Date.now;
        this.sleep = options.sleep ?? defaultSleep;
        this.log = options.log ?? logger;
        this.onActiveHandler = options.onActive ?? (snapshot => this.handleActive(snapshot));
        this.onInactiveHandler = options.onInactive ?? (snapshot => this.handleInactive(snapshot));

        if (config.NODE_ENV === 'production') {
            this.warnMissingControlConfig();
        }

        if (options.autoStart === true || (options.autoStart !== false && config.NODE_ENV === 'production')) {
            void this.start();
        } else if (options.autoStart !== false && process.env.NODE_ENV !== 'production') {
            this.initPassiveConsumer();
        }
    }

    public isActive(): boolean {
        return this.current?.activeApp === this.role;
    }

    public get snapshot(): FailoverSnapshot | null {
        return this.current;
    }

    public get stale(): boolean {
        return this.staleState;
    }

    public get receivedAt(): number | null {
        return this.lastReceivedAt;
    }

    public get activeApp(): InstanceRole | null {
        return this.current?.activeApp ?? null;
    }

    public get stateVersion(): string | null {
        return this.current?.stateVersion ?? null;
    }

    /** Para os timers e o boot em andamento. */
    public stop(): void {
        this.stopped = true;

        if (this.staleTimer) {
            clearInterval(this.staleTimer);
            this.staleTimer = null;
        }
    }

    /** Boot (GET único com retry) + timer de staleness. Usado pelo singleton. */
    public async start(): Promise<void> {
        if (this.started || this.stopped) {
            return;
        }

        this.started = true;

        await this.runBoot();

        if (this.stopped) {
            return;
        }

        this.startStaleTimer();
    }

    /**
     * Aplica um push de controle vindo do kami-dns.
     *
     * Aceita versões mais novas (ou qualquer versão quando o snapshot atual é
     * sintético) e trata versão igual como heartbeat: nada muda, mas o estado
     * volta a ser considerado fresco.
     */
    public receive(payload: unknown): ReceiveResult {
        const body: FailoverPushPayload =
            payload && typeof payload === 'object' ? (payload as FailoverPushPayload) : {};

        if (body.jobId !== this.jobId) {
            return { ok: false, status: 409, error: 'job_mismatch' };
        }

        if (body.localRole !== this.role) {
            return { ok: false, status: 409, error: 'role_mismatch' };
        }

        if (this.hostId && body.hostId !== this.hostId) {
            return { ok: false, status: 409, error: 'host_mismatch' };
        }

        const versionTime = parseStateVersion(body.stateVersion);

        if (versionTime === null || versionTime > this.now() + STATE_VERSION_FUTURE_TOLERANCE_MS) {
            return { ok: false, status: 400, error: 'invalid_state_version' };
        }

        if (body.activeApp === undefined || (body.activeApp !== null && !isInstanceRole(body.activeApp))) {
            return { ok: false, status: 400, error: 'invalid_active_app' };
        }

        if (body.dnsTarget !== undefined && body.dnsTarget !== null && !isInstanceRole(body.dnsTarget)) {
            return { ok: false, status: 400, error: 'invalid_dns_target' };
        }

        const activeHostId = readOptionalText(body.activeHostId);

        if (!activeHostId.ok) {
            return { ok: false, status: 400, error: 'invalid_active_host_id' };
        }

        const reason = readOptionalText(body.reason);

        if (!reason.ok) {
            return { ok: false, status: 400, error: 'invalid_reason' };
        }

        const current = this.current;

        if (current && current.source === 'agent') {
            const currentVersionTime = parseStateVersion(current.stateVersion);

            if (currentVersionTime !== null) {
                if (versionTime < currentVersionTime) {
                    return { ok: true, applied: false, reason: 'older_version', stateVersion: current.stateVersion };
                }

                if (versionTime === currentVersionTime) {
                    this.markReceived();

                    return { ok: true, applied: false, reason: 'heartbeat', stateVersion: current.stateVersion };
                }
            }
        }

        const stateVersion = body.stateVersion as string;

        this.applySnapshot({
            dnsTarget: body.dnsTarget ?? null,
            activeApp: body.activeApp,
            activeHostId: activeHostId.value,
            reason: reason.value,
            stateVersion,
            source: 'agent'
        });

        return { ok: true, applied: true, reason: 'accepted', stateVersion };
    }

    /**
     * Marca o estado como stale quando o último push passou da janela
     * configurada. Não desativa a instância: a decisão é manter o último
     * estado conhecido e apenas sinalizar a perda de sinal.
     */
    public checkStaleness(): boolean {
        if (!this.current || this.lastReceivedAt === null) {
            return this.staleState;
        }

        if (this.staleState) {
            return true;
        }

        if (this.now() - this.lastReceivedAt <= this.staleAfterMs) {
            return false;
        }

        this.staleState = true;

        this.log.error(`No state from kami-dns for more than ${this.staleAfterMs}ms; keeping the last known state`, {
            event: 'failover.state.stale',
            instance_role: this.role,
            active_app: this.current.activeApp,
            active_host_id: this.current.activeHostId,
            stale_after_ms: this.staleAfterMs,
            state_version: this.current.stateVersion,
            notifyDiscord: true
        });

        return true;
    }

    private warnMissingControlConfig(): void {
        if (!this.controlToken) {
            this.log.error('KAMI_DNS_CONTROL_TOKEN is not set; control pushes will be rejected', {
                event: 'failover.control.disabled',
                instance_role: this.role,
                notifyDiscord: true
            });
        }

        if (!this.hostId) {
            this.log.warn('HOST_ID is not set; /health will not identify the host and host validation is skipped', {
                event: 'failover.host_id.missing',
                instance_role: this.role,
                notifyDiscord: true
            });
        }
    }

    private initPassiveConsumer(): void {
        this.log.info('kami-dns consumer is disabled outside production; derive state from the last snapshot only', {
            event: 'failover.consumer.disabled',
            instance_role: this.role
        });

        if (this.role !== 'primary') {
            return;
        }

        this.current = {
            dnsTarget: this.role,
            activeApp: this.role,
            activeHostId: this.hostId ?? null,
            reason: 'non_production',
            stateVersion: new Date(this.now()).toISOString(),
            source: 'boot_fallback'
        };
        this.lastReceivedAt = this.now();
    }

    private async runBoot(): Promise<void> {
        const deadline = this.now() + this.bootGraceMs;
        const maxAttempts = Math.max(1, Math.ceil(this.bootGraceMs / Math.max(1, this.bootRetryMs)) + 1);

        for (let attempt = 0; attempt < maxAttempts && !this.stopped; attempt++) {
            const state = await this.fetchAgentState();

            // Um push que chegou durante o GET já resolveu o boot.
            if (this.stopped || this.stateResolvedByPush()) {
                return;
            }

            if (state?.ready) {
                if (state.activeApp) {
                    this.applyBootAgentState(state);
                    return;
                }

                // O agente respondeu, mas ainda não tem app ativa definida.
                if (this.role === 'primary') {
                    this.assumeAsActive('boot_no_state');
                } else {
                    this.log.warn(`kami-dns has no active app yet; ${this.role} stays passive`, {
                        event: 'failover.boot.passive',
                        instance_role: this.role,
                        reason: 'boot_no_state',
                        notifyDiscord: false
                    });
                }

                return;
            }

            if (this.now() >= deadline) {
                break;
            }

            await this.sleep(this.bootRetryMs);

            if (this.stopped || this.stateResolvedByPush()) {
                return;
            }
        }

        if (this.stopped) {
            return;
        }

        if (this.role === 'primary') {
            this.assumeAsActive('boot_fallback', true);
            return;
        }

        this.log.warn(`No state from kami-dns after ${this.bootGraceMs}ms; ${this.role} stays passive`, {
            event: 'failover.boot.passive',
            instance_role: this.role,
            reason: 'boot_fallback',
            boot_grace_ms: this.bootGraceMs,
            notifyDiscord: true
        });
    }

    private stateResolvedByPush(): boolean {
        return this.current?.source === 'agent';
    }

    private startStaleTimer(): void {
        if (process.env.NODE_ENV !== 'production' || this.staleTimer) {
            return;
        }

        const interval = Math.max(
            MIN_STALE_CHECK_INTERVAL_MS,
            Math.min(Math.floor(this.staleAfterMs / 3), MAX_STALE_CHECK_INTERVAL_MS)
        );

        this.staleTimer = setInterval(() => {
            this.checkStaleness();
        }, interval);
        this.staleTimer.unref?.();
    }

    private async fetchAgentState(): Promise<AgentState | null> {
        const url = `${this.agentStateUrl}/jobs/${encodeURIComponent(this.jobId)}/state`;

        try {
            const res = await this.fetchImpl(url, {
                method: 'GET',
                headers: { 'Cache-Control': 'no-cache' },
                signal: AbortSignal.timeout(this.bootRequestTimeoutMs)
            });

            if (!res?.ok) {
                return null;
            }

            const data = (await res.json()) as { ok?: boolean; jobId?: string; state?: unknown } | null;

            if (!data || typeof data !== 'object' || data.ok === false) {
                return null;
            }

            if (data.jobId && data.jobId !== this.jobId) {
                return null;
            }

            return this.readAgentState(data.state);
        } catch {
            return null;
        }
    }

    private readAgentState(value: unknown): AgentState | null {
        if (!value || typeof value !== 'object') {
            return null;
        }

        const state = value as Record<string, unknown>;
        const rawVersion = state.stateVersion;

        return {
            ready: state.ready === true,
            dnsTarget: asRoleOrNull(state.dnsTarget),
            activeApp: asRoleOrNull(state.activeApp),
            activeHostId: typeof state.activeHostId === 'string' ? state.activeHostId : null,
            reason: typeof state.reason === 'string' ? state.reason : null,
            stateVersion:
                parseStateVersion(rawVersion) === null ? new Date(this.now()).toISOString() : (rawVersion as string)
        };
    }

    private applyBootAgentState(state: AgentState): void {
        this.applySnapshot({
            dnsTarget: state.dnsTarget,
            activeApp: state.activeApp,
            activeHostId: state.activeHostId,
            reason: state.reason,
            stateVersion: state.stateVersion,
            source: 'agent'
        });

        this.log.info(`kami-dns state applied on boot (${state.activeApp}; ${state.reason ?? 'no reason'})`, {
            event: 'failover.boot.applied',
            instance_role: this.role,
            active_app: state.activeApp,
            active_host_id: state.activeHostId,
            reason: state.reason,
            state_version: state.stateVersion
        });
    }

    private assumeAsActive(reason: string, notifyDiscord: boolean = false): void {
        this.applySnapshot({
            dnsTarget: this.role,
            activeApp: this.role,
            activeHostId: this.hostId ?? null,
            reason,
            stateVersion: new Date(this.now()).toISOString(),
            source: 'boot_fallback'
        });

        this.log.warn(`Assumed as active by boot fallback (${reason})`, {
            event: 'failover.boot.fallback',
            instance_role: this.role,
            active_app: this.role,
            active_host_id: this.hostId ?? null,
            reason,
            notifyDiscord
        });
    }

    private applySnapshot(next: FailoverSnapshot): void {
        const wasActive = this.isActive();
        const nextIsActive = next.activeApp === this.role;

        this.current = next;
        this.markReceived();

        if (wasActive === nextIsActive) {
            return;
        }

        if (nextIsActive) {
            this.onActiveHandler(next);
        } else {
            this.onInactiveHandler(next);
        }
    }

    private markReceived(): void {
        this.lastReceivedAt = this.now();

        if (!this.staleState) {
            return;
        }

        this.staleState = false;

        this.log.info('kami-dns state recovered; staleness cleared', {
            event: 'failover.state.recovered',
            instance_role: this.role,
            state_version: this.stateVersion
        });
    }

    private handleActive(snapshot: FailoverSnapshot): void {
        if (process.env.NODE_ENV === 'test') {
            return;
        }

        const isContingency = this.role !== 'primary';
        const message = `${capitalizedRole(this.role)} is now active (kami-dns: ${snapshot.reason ?? 'unknown'})`;
        const context = {
            event: 'failover.takeover',
            instance_role: this.role,
            active_app: snapshot.activeApp,
            active_host_id: snapshot.activeHostId,
            reason: snapshot.reason,
            state_version: snapshot.stateVersion,
            notifyDiscord: isContingency
        };

        if (isContingency) {
            this.log.error(message, context);
            void botPresence.enable(CONTINGENCY_PRESENCE).catch(error => this.reportPresenceError('enable', error));
        } else {
            this.log.info(message, context);
            void botPresence.enable().catch(error => this.reportPresenceError('enable', error));
        }

        botStatus.enable();
    }

    private handleInactive(snapshot: FailoverSnapshot): void {
        if (process.env.NODE_ENV === 'test') {
            return;
        }

        this.log.error(
            `${capitalizedRole(this.role)} is no longer active (kami-dns: ${snapshot.reason ?? 'unknown'})`,
            {
                event: 'failover.handback',
                instance_role: this.role,
                active_app: snapshot.activeApp,
                active_host_id: snapshot.activeHostId,
                reason: snapshot.reason,
                state_version: snapshot.stateVersion,
                notifyDiscord: true
            }
        );

        void botPresence.disable().catch(error => this.reportPresenceError('disable', error));
        botStatus.disable();
    }

    private reportPresenceError(action: 'enable' | 'disable', error: unknown): void {
        this.log.error(error, {
            event: 'failover.presence.error',
            instance_role: this.role,
            action
        });
    }
}

const takeOver = new TakeOver();

export default takeOver;
