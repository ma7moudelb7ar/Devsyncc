import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  applicationDefault,
  getApps,
  initializeApp,
  type App,
} from 'firebase-admin/app';
import { getMessaging, type Message } from 'firebase-admin/messaging';
@Injectable()
export class FirebasePushTransport implements OnModuleInit {
  private app?: App;
  constructor(@Inject(ConfigService) private config: ConfigService) {}
  get enabled() {
    return Boolean(this.app);
  }
  onModuleInit() {
    if (this.config.get<boolean>('FIREBASE_PUSH_ENABLED') === true)
      this.app =
        getApps().find((app) => app.name === 'devsync-push') ??
        initializeApp(
          {
            credential: applicationDefault(),
            projectId: this.config.getOrThrow<string>('FIREBASE_PROJECT_ID'),
          },
          'devsync-push',
        );
  }
  async send(message: Message) {
    if (!this.app) throw new Error('Push is disabled');
    return getMessaging(this.app).send(message);
  }
}
