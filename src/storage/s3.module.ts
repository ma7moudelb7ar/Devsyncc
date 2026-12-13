import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { S3Disk } from '@nestjs/storage';
import { createS3Options } from './s3.config.js';
import { S3_DISK } from './s3.constants.js';
import { S3Service } from './s3.service.js';

@Module({
  imports: [ConfigModule],
  providers: [
    {
      provide: S3_DISK,
      inject: [ConfigService],
      useFactory: (config: ConfigService) =>
        new S3Disk(createS3Options(config)),
    },
    S3Service,
  ],
  exports: [S3Service],
})
export class S3Module {}
