import { Router, Request, Response } from 'express';
import db from '../configs/database';
import config from '../configs/config';
import takeOver from '../modules/take-over';

const router = Router();

router.get('/', (req: Request, res: Response) => {
    res.set('Cache-Control', 'no-store');

    res.status(200).json({
        ok: true,
        hostId: config.HOST_ID ?? null,
        role: config.INSTANCE_TYPE,
        activeApp: takeOver.activeApp,
        isLocalActive: takeOver.isActive(),
        stale: takeOver.stale,
        stateVersion: takeOver.stateVersion,
        timestamp: Date.now()
    });
});

router.get('/ping', (req: Request, res: Response) => {
    res.status(200).json({ pong: true, instance_type: config.INSTANCE_TYPE, timestamp: Date.now() });
});

router.get('/status', async (req: Request, res: Response) => {
    try {
        let dbStatus: { ok: boolean }[] = await db.$queryRaw`SELECT true as ok`;

        if (dbStatus[0].ok === true) {
            res.status(200).json({
                instance_type: config.INSTANCE_TYPE,
                status: 'healthy',
                db: 'ok',
                timestamp: Date.now()
            });
        } else {
            res.status(503).json({
                instance_type: config.INSTANCE_TYPE,
                status: 'unhealthy',
                db: 'failed',

                timestamp: Date.now()
            });
        }
    } catch (err) {
        res.status(503).json({
            instance_type: config.INSTANCE_TYPE,
            status: 'unhealthy',
            db: 'failed',
            timestamp: Date.now()
        });
    }
});

export default router;
