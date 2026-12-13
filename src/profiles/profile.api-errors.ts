import { applyDecorators } from '@nestjs/common';
import { ApiResponse } from '@nestjs/swagger';
export function ApiDeveloperErrors() {
  return applyDecorators(
    ...(
      [
        [
          400,
          'VALIDATION_FAILED. Localized field errors: required fields, text/array limits, catalog IDs, HTTP(S) links, real image type/size and upload counts.',
        ],
        [
          401,
          'SESSION_INVALID. A valid access token and current session are required.',
        ],
        [
          403,
          'DEVELOPER_ONLY. Clients, Admin accounts and suspended/inactive developers cannot use these actions.',
        ],
        [
          409,
          'PROFILE_CHANGED, AVAILABILITY_PROFILE_REQUIRED, PORTFOLIO_PROFILE_REQUIRED or PORTFOLIO_LIMIT. Reload current state; do not overwrite a newer edit.',
        ],
        [
          503,
          'PROFILE_SAVE_FAILED, AVAILABILITY_SAVE_FAILED or PORTFOLIO_SAVE_FAILED. No partial portfolio item is committed.',
        ],
      ] as const
    ).map(([status, description]) =>
      ApiResponse({
        status,
        description,
        schema: { $ref: '#/components/schemas/ApiError' },
      }),
    ),
  );
}
