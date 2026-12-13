import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { AppModule, ObserveInstrument } from './app.module.js';
import { setupSwagger } from './docs/swagger.js';
import { browserOrigins } from './config/cors.js';

async function bootstrap() {
  const app = await NestFactory.create(AppModule, {
    instrument: ObserveInstrument,
  });

  // Enable CORS for Angular frontend
  app.enableCors({
    origin: browserOrigins(),
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  });

  app.enableShutdownHooks();

  setupSwagger(app);

  const port = app.get(ConfigService).getOrThrow<number>('PORT');

  await app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
    console.log(`Swagger documentation: http://localhost:${port}/api/docs`);
  });
}

await bootstrap();
