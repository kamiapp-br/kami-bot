import { Router, Request, Response, NextFunction } from 'express';
import { timingSafeEqual } from 'crypto';
import takeOver from '../modules/take-over';

const router = Router();

/**
 * Cabeçalhos que um proxy/túnel adiciona. O push do kami-dns é direto em
 * loopback e não os envia; se algum aparecer, a requisição veio da borda.
 * A defesa principal continua sendo não publicar /internal/* no ingress.
 */
const PROXY_HEADERS = [
    'cf-connecting-ip',
    'cf-ray',
    'forwarded',
    'true-client-ip',
    'x-forwarded-for',
    'x-forwarded-proto',
    'x-real-ip'
] as const;

export function isProxiedRequest(req: Request): boolean {
    return PROXY_HEADERS.some(header => req.headers[header] !== undefined);
}

/** Aceita apenas conexões de loopback: o agente kami-dns fala com o bot localmente. */
export function isLoopbackAddress(address: string | undefined | null): boolean {
    if (!address) {
        return false;
    }

    if (address === '::1') {
        return true;
    }

    const normalized = address.startsWith('::ffff:') ? address.slice('::ffff:'.length) : address;

    return /^127(?:\.\d{1,3}){3}$/.test(normalized);
}

function tokenMatches(provided: string | undefined, expected: string | undefined): boolean {
    if (!provided || !expected) {
        return false;
    }

    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);

    return providedBuffer.length === expectedBuffer.length && timingSafeEqual(providedBuffer, expectedBuffer);
}

function readBearerToken(header: string | undefined): string | undefined {
    if (!header) {
        return undefined;
    }

    const [scheme, ...rest] = header.trim().split(/\s+/);

    if (scheme?.toLowerCase() !== 'bearer' || rest.length === 0) {
        return undefined;
    }

    return rest.join(' ');
}

function authorizeControl(req: Request, res: Response, next: NextFunction) {
    if (!isLoopbackAddress(req.socket.remoteAddress)) {
        return res.status(403).json({ ok: false, error: 'loopback_only' });
    }

    if (isProxiedRequest(req)) {
        return res.status(403).json({ ok: false, error: 'proxied_request' });
    }

    const expectedToken = takeOver.controlToken;

    if (!expectedToken) {
        return res.status(503).json({ ok: false, error: 'control_token_not_configured' });
    }

    if (!tokenMatches(readBearerToken(req.headers.authorization), expectedToken)) {
        return res.status(401).json({ ok: false, error: 'unauthorized' });
    }

    return next();
}

router.post('/failover-state', authorizeControl, (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');

    const result = takeOver.receive(req.body);

    if (!result.ok) {
        return res.status(result.status).json({ ok: false, error: result.error });
    }

    return res.status(200).json({
        ok: true,
        applied: result.applied,
        stateVersion: result.stateVersion,
        reason: result.reason
    });
});

router.get('/failover-state', authorizeControl, (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');

    return res.status(200).json({
        ok: true,
        stale: takeOver.stale,
        receivedAt: takeOver.receivedAt,
        state: takeOver.snapshot
    });
});

export default router;
