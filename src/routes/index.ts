import { Router } from 'express';
import interactions from './interactions.route';
import health from './health.route';
import internal from './internal.route';

const router = Router();

router.use('/health', health);
router.use('/internal', internal);
router.use(interactions);

export default router;
