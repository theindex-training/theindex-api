import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AccountEntity } from '../accounts/account.entity';
import { AppPlatform } from './app-platform.enum';

/**
 * Who uses the installed app (the web app added to a home screen), to measure adoption: the
 * front reports at most once a day while it runs installed, for the signed-in account.
 */
@Injectable()
export class AppUsageService {
  constructor(
    @InjectRepository(AccountEntity)
    private readonly accounts: Repository<AccountEntity>,
  ) {}

  /**
   * Records that the account's app ran installed now, on `platform`: `appInstalledAt` keeps the
   * first report, `appLastSeenAt` and `appPlatform` take the latest.
   */
  async report(accountId: string, platform: AppPlatform): Promise<void> {
    await this.accounts
      .createQueryBuilder()
      .update(AccountEntity)
      .set({
        appInstalledAt: () => 'COALESCE("appInstalledAt", now())',
        appLastSeenAt: () => 'now()',
        appPlatform: platform,
      })
      .where('id = :accountId', { accountId })
      .execute();
  }
}
