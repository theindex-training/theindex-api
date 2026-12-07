import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppInstallEntity } from './app-install.entity';
import { AppPlatform } from './app-platform.enum';

/**
 * Who uses the installed app (the web app added to a home screen), to measure adoption: the
 * front reports at most once a day per device while it runs installed, for the signed-in account.
 */
@Injectable()
export class AppUsageService {
  constructor(
    @InjectRepository(AppInstallEntity)
    private readonly installs: Repository<AppInstallEntity>,
  ) {}

  /**
   * Records that the account's app ran installed now, on `platform`: the account and platform's
   * row keeps its first report as `firstSeenAt` and takes this one as `lastSeenAt`. Other
   * platforms' rows are left as they are.
   */
  async report(accountId: string, platform: AppPlatform): Promise<void> {
    await this.installs
      .createQueryBuilder()
      .insert()
      .into(AppInstallEntity)
      .values({
        accountId,
        platform,
        firstSeenAt: () => 'now()',
        lastSeenAt: () => 'now()',
      })
      .orUpdate(['lastSeenAt'], ['accountId', 'platform'])
      .execute();
  }
}
