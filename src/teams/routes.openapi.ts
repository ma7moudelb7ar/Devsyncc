import type { OpenAPIObject } from '@nestjs/swagger';

export function augmentRoutes(document: OpenAPIObject) {
  for (const path of ['/teams/{id}/profile']) {
    const operation = document.paths[path]?.get;
    if (operation) operation.security = [{}, { 'access-token': [] }];
  }
  for (const path of [
    '/teams/{id}/portfolio',
    '/teams/{id}/portfolio/{itemId}',
  ]) {
    const operation =
      path.endsWith('/profile') || path.endsWith('/{itemId}')
        ? document.paths[path]?.put
        : document.paths[path]?.post;
    const body = operation?.requestBody;
    if (body && !('$ref' in body)) {
      const multipart = body.content['multipart/form-data'];
      if (multipart)
        multipart.encoding = Object.fromEntries(
          (path.endsWith('/profile')
            ? ['skills', 'links']
            : path.endsWith('/{itemId}')
              ? ['technologies', 'retainedImageIds', 'imageOrder']
              : ['technologies']
          ).map((name) => [name, { contentType: 'application/json' }]),
        );
    }
  }
}
