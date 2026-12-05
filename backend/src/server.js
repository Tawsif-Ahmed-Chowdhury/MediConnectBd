import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { env } from './config/env.js';
import healthRoutes from './routes/health-routes.js';
import { errorHandler, notFound } from './middleware/error-handler.js';

const app = express();
app.disable('x-powered-by');
app.use(helmet());
app.use(cors({
  origin(origin, callback) {
    if (!origin || env.allowedOrigins.includes(origin)) return callback(null, true);
    callback(new Error('Origin is not allowed by CORS.'));
  },
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 600
}));
app.use(express.json({ limit: '100kb', strict: true }));
app.use('/api', healthRoutes);
app.use(notFound);
app.use(errorHandler);

app.listen(env.PORT, '0.0.0.0', () => {
  console.log(`MediConnectBd API listening on port ${env.PORT}`);
});
