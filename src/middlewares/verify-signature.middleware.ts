import { Request, Response, NextFunction } from 'express';
import config from '../configs/config';
import nacl from 'tweetnacl';
import { timingSafeEqual } from 'crypto';

/** Tolerância do timestamp da interação (mesma janela recomendada pelo Discord). */
export const SIGNATURE_MAX_AGE_SECONDS = 300;

// Rotas que NÃO usam o API_TOKEN genérico deste middleware:
// - /health: público de propósito (liveness consultado pelo kami-dns);
// - /internal/failover-state: autentica sozinha na rota (loopback + rejeição
//   de proxy + Bearer KAMI_DNS_CONTROL_TOKEN), porque o agente kami-dns tem
//   credencial própria e não deve conhecer o API_TOKEN do bot.
const ROUTES_WITHOUT_API_TOKEN = new Set([
    'GET|/health',
    'GET|/health/',
    'GET|/health/ping',
    'HEAD|/health/ping',
    'POST|/internal/failover-state',
    'GET|/internal/failover-state'
]);

function tokenMatches(provided: string | undefined, expected: string | undefined): boolean {
    if (!provided || !expected) {
        return false;
    }

    const providedBuffer = Buffer.from(provided);
    const expectedBuffer = Buffer.from(expected);

    return providedBuffer.length === expectedBuffer.length && timingSafeEqual(providedBuffer, expectedBuffer);
}

export default function verifySignature(req: Request, res: Response, next: NextFunction) {
    const route = `${req.method}|${req.baseUrl}${req.path}`;

    if (ROUTES_WITHOUT_API_TOKEN.has(route)) {
        return next();
    }

    if (route == 'POST|/interactions') {
        const signature = req.get('x-signature-ed25519')!;
        const timestamp = req.get('x-signature-timestamp')!;

        // Assinatura válida de uma interação antiga continua válida para
        // sempre; a janela de tempo impede replay de um payload capturado.
        const timestampSeconds = Number(timestamp);

        if (
            !Number.isFinite(timestampSeconds) ||
            Math.abs(Date.now() / 1000 - timestampSeconds) > SIGNATURE_MAX_AGE_SECONDS
        ) {
            return res.status(401).send({ error: 'Bad request signature' });
        }

        let isVerified = false;
        try {
            isVerified = nacl.sign.detached.verify(
                Buffer.from(timestamp + req.rawBody),
                Buffer.from(signature, 'hex'),
                Buffer.from(config.PUBLIC_KEY, 'hex')
            );
        } catch (err) {
            return res.status(401).send({ error: 'Bad request signature' });
        }

        if (!isVerified) {
            return res.status(401).send({ error: 'Bad request signature' });
        } else {
            next();
        }
    } else {
        if (tokenMatches(req.headers.authorization, config.API_TOKEN)) {
            next();
        } else {
            res.status(403).send({ error: 'Rota não disponível para o público' });
        }
    }
}
