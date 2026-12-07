import { Router } from 'express';
import { authenticate } from '../middleware/authenticate.js';
import { health } from '../controllers/health-controller.js';
import { consultationIceServers } from '../controllers/consultation-controller.js';

const router = Router();
router.get('/health', health);
router.get('/consultations/:id/ice-servers', authenticate, consultationIceServers);

export default router;
