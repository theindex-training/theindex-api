import { authImports } from '../../test/int/auth-setup';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { AppPlatform } from './app-platform.enum';
import { AppUsageModule } from './app-usage.module';
import { AppUsageService } from './app-usage.service';

/** APP-01: the installed app's reports, which measure adoption. */
describe('App usage (integration)', () => {
  const fixtures = setupIntegrationSuite({
    extraImports: [...authImports(), AppUsageModule],
  });

  async function account(email: string) {
    return fixtures().ds.getRepository(AccountEntity).save({
      email,
      role: AccountRole.TRAINEE,
      status: AccountStatus.ACTIVE,
      passwordHash: null,
    });
  }

  const row = (id: string) =>
    fixtures().ds.getRepository(AccountEntity).findOneByOrFail({ id });

  it('starts with no app, then keeps the first report as installed and the latest as last seen, with its platform', async () => {
    const usage = fixtures().moduleRef.get(AppUsageService);
    const ana = await account('ana@example.com');
    const ivan = await account('ivan@example.com');

    expect(await row(ana.id)).toMatchObject({
      appInstalledAt: null,
      appLastSeenAt: null,
      appPlatform: null,
    });

    await usage.report(ana.id, AppPlatform.IOS);
    const first = await row(ana.id);
    expect(first.appPlatform).toBe(AppPlatform.IOS);
    expect(first.appInstalledAt).toBeInstanceOf(Date);
    expect(first.appLastSeenAt?.getTime()).toBe(
      first.appInstalledAt?.getTime(),
    );

    // A later report, from another device: last seen and platform move, installed stays.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await usage.report(ana.id, AppPlatform.ANDROID);
    const later = await row(ana.id);
    expect(later.appPlatform).toBe(AppPlatform.ANDROID);
    expect(later.appInstalledAt?.getTime()).toBe(
      first.appInstalledAt?.getTime(),
    );
    expect(later.appLastSeenAt!.getTime()).toBeGreaterThan(
      first.appLastSeenAt!.getTime(),
    );

    // Only the reporting account changes.
    expect(await row(ivan.id)).toMatchObject({
      appInstalledAt: null,
      appLastSeenAt: null,
      appPlatform: null,
    });
  });
});
