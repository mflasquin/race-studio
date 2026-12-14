import Fastify from 'fastify';
import { CORE_VERSION } from '@race-studio/core';

// Petit serveur local : lira les fichiers du projet et lancera ffmpeg.
const PORT = Number(process.env.PORT ?? 4300);

const app = Fastify({ logger: true });

app.get('/api/health', async () => ({ ok: true, core: CORE_VERSION }));

app.listen({ port: PORT, host: '127.0.0.1' }).catch((err) => {
  app.log.error(err);
  process.exit(1);
});
