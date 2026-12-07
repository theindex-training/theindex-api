import { authImports } from '../../test/int/auth-setup';
import { setupIntegrationSuite } from '../../test/int/test-app';
import { AccountEntity } from '../accounts/account.entity';
import { AccountRole } from '../common/enums/account-role.enum';
import { AccountStatus } from '../common/enums/account-status.enum';
import { AppInstallEntity } from './app-install.entity';
import { AppPlatform } from './app-platform.enum';
import { AppUsageModule } from './app-usage.module';
import { AppUsageService } from './app-usage.service';

/** APP-01: the installed app's reports, which measure adoption, a row per account and platform. */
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

  const installs = (accountId: string) =>
    fixtures()
      .ds.getRepository(AppInstallEntity)
      .find({ where: { accountId }, order: { platform: 'ASC' } });

  const pause = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

  it('keeps each platform apart: its first report and its latest, without touching the others', async () => {
    const usage = fixtures().moduleRef.get(AppUsageService);
    const ana = await account('ana@example.com');
    const ivan = await account('ivan@example.com');
    expect(await installs(ana.id)).toEqual([]);

    await usage.report(ana.id, AppPlatform.IOS);
    const [iphone] = await installs(ana.id);
    expect(iphone).toMatchObject({ platform: AppPlatform.IOS });
    expect(iphone.lastSeenAt.getTime()).toBe(iphone.firstSeenAt.getTime());

    // The same person installs it on a Mac too: a second row, the iPhone's stays as it was.
    await pause();
    await usage.report(ana.id, AppPlatform.DESKTOP);
    const both = await installs(ana.id);
    expect(both.map((row) => row.platform)).toEqual([
      AppPlatform.DESKTOP,
      AppPlatform.IOS,
    ]);
    expect(both[1]).toEqual(iphone);

    // The iPhone again the next day: only its last seen moves.
    await pause();
    await usage.report(ana.id, AppPlatform.IOS);
    const [mac, iphoneLater] = await installs(ana.id);
    expect(mac).toEqual(both[0]);
    expect(iphoneLater.firstSeenAt.getTime()).toBe(
      iphone.firstSeenAt.getTime(),
    );
    expect(iphoneLater.lastSeenAt.getTime()).toBeGreaterThan(
      iphone.lastSeenAt.getTime(),
    );

    // Only the reporting account has rows.
    expect(await installs(ivan.id)).toEqual([]);
  });

  it('goes with the account when it is deleted', async () => {
    const usage = fixtures().moduleRef.get(AppUsageService);
    const ana = await account('ana@example.com');
    await usage.report(ana.id, AppPlatform.ANDROID);

    await fixtures().ds.getRepository(AccountEntity).delete({ id: ana.id });

    expect(await fixtures().ds.getRepository(AppInstallEntity).count()).toBe(0);
  });
});
