import { applyDecorators, Controller, Get, Header } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { readFile } from 'node:fs/promises';

const policy = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "connect-src 'self'",
  "img-src 'self' data:",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function pageHeaders(contentType: string) {
  return applyDecorators(
    Header('Content-Type', contentType),
    Header('Cache-Control', 'no-store'),
    Header('Referrer-Policy', 'no-referrer'),
    Header('X-Content-Type-Options', 'nosniff'),
    Header('Content-Security-Policy', policy),
    Header('X-Frame-Options', 'DENY'),
  );
}

// Fixed asset names only: user input is never interpolated into HTML or paths.
function asset(name: 'index.html' | 'styles.css' | 'app.js') {
  return readFile(new URL(`./web/${name}`, import.meta.url), 'utf8');
}

@ApiExcludeController()
@Controller('reset-password')
export class PasswordResetPageController {
  @Get()
  @pageHeaders('text/html; charset=utf-8')
  page() {
    return asset('index.html');
  }

  @Get('styles.css')
  @pageHeaders('text/css; charset=utf-8')
  styles() {
    return asset('styles.css');
  }

  @Get('app.js')
  @pageHeaders('text/javascript; charset=utf-8')
  script() {
    return asset('app.js');
  }
}
