import { Discord_Id, Channel_Id, Msg_Id } from '../types/validations';
import { isInstanceRole, type InstanceRole } from '../types/instance';
import process from 'node:process';
import { readFileSync } from 'node:fs';
import path from 'node:path';

// O arquivo de ambiente é carregado pelo próprio Node via
// `--env-file-if-exists` (npm start e PM2 apontam para o `.env` da raiz).
// Para usar outro caminho, defina `KAMI_ENV_FILE` no processo; não existe
// loader próprio aqui e `prod.env`/`test.env` não são mais usados.
const packageJson = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), { encoding: 'utf-8' }));

const instanceType = process.env.INSTANCE_TYPE;

if (!isInstanceRole(instanceType)) {
    throw new Error(`INSTANCE_TYPE inválido: ${instanceType ?? 'undefined'}. Use primary, secondary ou backup.`);
}

function normalizeLoggerUrl(value: string | undefined): string | undefined {
    const trimmed = value?.trim();

    if (!trimmed) {
        return undefined;
    }

    return trimmed.replace(/\/socket\.io\/?$/, '').replace(/\/+$/, '');
}

function isValidHttpUrl(value: string | undefined): boolean {
    if (!value) {
        return false;
    }

    try {
        const url = new URL(value);
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

function normalizeAgentStateUrl(value: string | undefined): string {
    return (value?.trim() || 'http://127.0.0.1:3005').replace(/\/+$/, '');
}

function isLoopbackHost(hostname: string): boolean {
    const host = hostname.replace(/^\[|\]$/g, '').toLowerCase();

    return host === '127.0.0.1' || host === 'localhost' || host === '::1';
}

function toPositiveInteger(value: string | undefined, fallback: number): number {
    const trimmed = value?.trim();

    if (!trimmed) {
        return fallback;
    }

    return Number(trimmed);
}

function requireNonEmpty(
    errors: string[],
    name: string,
    value: string | undefined,
    options: { minLength?: number } = {}
): void {
    const trimmed = value?.trim();

    if (!trimmed) {
        errors.push(`${name} é obrigatória`);
        return;
    }

    if (options.minLength && trimmed.length < options.minLength) {
        errors.push(`${name} deve ter pelo menos ${options.minLength} caracteres`);
    }
}

const config: EnvVars = {
    NODE_ENV: process.env.NODE_ENV as 'development' | 'production' | 'test',
    DATABASE_URL: process.env.DATABASE_URL as string,
    PORT: Number(process.env.PORT),
    BOT_TOKEN: process.env.BOT_TOKEN as string,
    PUBLIC_KEY: process.env.PUBLIC_KEY as string,
    CLIENT_ID: new Discord_Id(process.env.CLIENT_ID as string),
    CLIENT_SECRET: process.env.CLIENT_SECRET as string,
    OWNER_ID: new Discord_Id(process.env.OWNER_ID as string),
    LOG_CHANNEL_ID: new Channel_Id(process.env.LOG_CHANNEL_ID as string),
    COMMAND_WEBHOOK_ID: new Discord_Id(process.env.COMMAND_WEBHOOK_ID as string),
    COMMAND_WEBHOOK_TOKEN: process.env.COMMAND_WEBHOOK_TOKEN as string,
    LOG_WEBHOOK_ID: new Discord_Id(process.env.LOG_WEBHOOK_ID as string),
    LOG_WEBHOOK_TOKEN: process.env.LOG_WEBHOOK_TOKEN as string,
    BOT_STATUS_CHANNEL_ID: new Channel_Id(process.env.BOT_STATUS_CHANNEL_ID as string),
    BOT_STATUS_MESSAGE_ID: new Msg_Id(process.env.BOT_STATUS_MESSAGE_ID as string),
    EMBED_COLOR: process.env.EMBED_COLOR as string,
    VERSION: packageJson.version || (process.env.version as string),
    API_TOKEN: process.env.API_TOKEN as string,
    KAMI_SITE_URL: (process.env.KAMI_SITE_URL || 'https://kamiapp.com.br').trim().replace(/\/+$/, ''),
    BOT_SYNC_TOKEN: process.env.BOT_SYNC_TOKEN?.trim() || '',
    INSTANCE_TYPE: instanceType as InstanceRole,
    LOGGER_URL: normalizeLoggerUrl(process.env.LOGGER_URL),
    LOGGER_TOKEN: process.env.LOGGER_TOKEN?.trim() || undefined,
    INSTANCE_NAME: process.env.INSTANCE_NAME?.trim() || instanceType,
    HOST_ID: process.env.HOST_ID?.trim() || undefined,
    KAMI_DNS_JOB_ID: process.env.KAMI_DNS_JOB_ID?.trim() || 'kami-bot',
    KAMI_DNS_AGENT_STATE_URL: normalizeAgentStateUrl(process.env.KAMI_DNS_AGENT_STATE_URL),
    KAMI_DNS_CONTROL_TOKEN: process.env.KAMI_DNS_CONTROL_TOKEN?.trim() || undefined,
    KAMI_DNS_STATE_STALE_MS: toPositiveInteger(process.env.KAMI_DNS_STATE_STALE_MS, 180000),
    KAMI_DNS_BOOT_GRACE_MS: toPositiveInteger(process.env.KAMI_DNS_BOOT_GRACE_MS, 60000)
};

function failConfig(errors: string[]): never {
    const message = `Configuração inválida:\n- ${errors.join('\n- ')}`;

    console.error(message);

    if (process.env.NODE_ENV === 'test') {
        throw new Error(message);
    }

    process.exit(1);
}

const validationErrors: string[] = [];

const validNodeEnvs = ['development', 'production', 'test'];
if (!config.NODE_ENV || !validNodeEnvs.includes(config.NODE_ENV)) {
    validationErrors.push(`NODE_ENV deve ser um de: ${validNodeEnvs.join(', ')}`);
}

const isTestEnv = process.env.NODE_ENV === 'test';
const portIsValid = Number.isInteger(config.PORT) && config.PORT >= (isTestEnv ? 0 : 1) && config.PORT <= 65535;
if (!portIsValid) {
    validationErrors.push('PORT deve ser um inteiro entre 1 e 65535');
}

requireNonEmpty(validationErrors, 'DATABASE_URL', config.DATABASE_URL);
requireNonEmpty(validationErrors, 'BOT_TOKEN', config.BOT_TOKEN);
requireNonEmpty(validationErrors, 'PUBLIC_KEY', config.PUBLIC_KEY);
requireNonEmpty(validationErrors, 'CLIENT_SECRET', config.CLIENT_SECRET);
requireNonEmpty(validationErrors, 'API_TOKEN', config.API_TOKEN);
requireNonEmpty(validationErrors, 'COMMAND_WEBHOOK_TOKEN', config.COMMAND_WEBHOOK_TOKEN);
requireNonEmpty(validationErrors, 'LOG_WEBHOOK_TOKEN', config.LOG_WEBHOOK_TOKEN);

if (config.DATABASE_URL && !/^postgres(ql)?:\/\//i.test(config.DATABASE_URL)) {
    validationErrors.push('DATABASE_URL deve ser uma URL PostgreSQL');
}

if (config.PUBLIC_KEY && !/^[0-9a-f]{64}$/i.test(config.PUBLIC_KEY)) {
    validationErrors.push('PUBLIC_KEY deve ter 64 caracteres hexadecimais');
}

const embedColor = Number(config.EMBED_COLOR);
if (!Number.isInteger(embedColor) || embedColor < 0 || embedColor > 0xffffff) {
    validationErrors.push('EMBED_COLOR deve ser uma cor hexadecimal (ex.: 0x0082FF)');
}

if (!isValidHttpUrl(config.KAMI_SITE_URL)) {
    validationErrors.push('KAMI_SITE_URL deve ser uma URL http(s) válida');
}

if (!!config.LOGGER_URL !== !!config.LOGGER_TOKEN) {
    validationErrors.push('LOGGER_URL e LOGGER_TOKEN devem ser definidos juntos');
}

if (config.LOGGER_URL && !isValidHttpUrl(config.LOGGER_URL)) {
    validationErrors.push('LOGGER_URL deve ser uma URL http(s) válida');
}

if (config.LOGGER_TOKEN && !config.LOGGER_TOKEN.startsWith('klp_')) {
    validationErrors.push('LOGGER_TOKEN deve começar com "klp_"');
}

if (!isValidHttpUrl(config.KAMI_DNS_AGENT_STATE_URL)) {
    validationErrors.push('KAMI_DNS_AGENT_STATE_URL deve ser uma URL http(s) válida');
} else if (!isLoopbackHost(new URL(config.KAMI_DNS_AGENT_STATE_URL).hostname)) {
    validationErrors.push('KAMI_DNS_AGENT_STATE_URL deve apontar para o loopback (127.0.0.1, localhost ou ::1)');
}

for (const [name, value] of [
    ['KAMI_DNS_STATE_STALE_MS', config.KAMI_DNS_STATE_STALE_MS],
    ['KAMI_DNS_BOOT_GRACE_MS', config.KAMI_DNS_BOOT_GRACE_MS]
] as const) {
    if (!Number.isInteger(value) || value < 1) {
        validationErrors.push(`${name} deve ser um inteiro positivo`);
    }
}

if (validationErrors.length > 0) {
    failConfig(validationErrors);
}

export default config;
