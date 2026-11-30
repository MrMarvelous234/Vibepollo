import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { localRoute, expect, test, type Page } from './fixtures';

const screenshotDirectory =
  process.env.VIBEPOLLO_TEST_OUTPUT ||
  process.env.VIBESHINE_TEST_OUTPUT ||
  join(tmpdir(), 'vibepollo-ui-results');

type Overrides = Record<string, string>;
type Device = {
  uuid: string;
  name: string;
  enabled: boolean;
  connected: boolean;
  last_seen: number;
  config_overrides: Overrides;
  override_profiles?: Record<string, Overrides>;
  active_override_profile?: string;
};

function twoProfileDevice(): Device {
  return {
    uuid: 'alpha',
    name: 'Living room',
    enabled: true,
    connected: false,
    last_seen: 1_788_955_190,
    config_overrides: { dd_configuration_option: 'ensure_active' },
    override_profiles: {
      Gaming: { dd_configuration_option: 'ensure_active' },
      Movie: { dd_configuration_option: 'verify_only', dd_virtual_display_scale: '150' },
    },
    active_override_profile: 'Gaming',
  };
}

function plainDevice(): Device {
  return {
    uuid: 'beta',
    name: 'Bedroom',
    enabled: true,
    connected: false,
    last_seen: 1_788_955_000,
    config_overrides: { dd_configuration_option: 'ensure_only_display' },
  };
}

// A small host double: the list always reflects what the last update stored.
async function installFixture(
  page: Page,
  devices: Device[],
  options: { rejectSwitch?: boolean } = {},
) {
  const calls = { updates: [] as Record<string, unknown>[], rejectSwitch: options.rejectSwitch };

  await localRoute(page, '**/api/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    // The glob also matches the dev server's own /v2/api/*.ts modules.
    if (!path.startsWith('/api/')) {
      await route.fallback();
      return;
    }
    let body: unknown = { status: true };
    if (path === '/api/auth/status') {
      body = { authenticated: true, login_required: false, credentials_configured: true };
    } else if (path === '/api/configLocale') {
      body = { locale: 'en' };
    } else if (path === '/api/csrf-token') {
      body = { csrf_token: 'fixture-token' };
    } else if (path === '/api/config') {
      body = { status: true, virtual_display_mode: 'per_client' };
    } else if (path === '/api/metadata') {
      body = { status: true, platform: 'windows', version: 'fixture' };
    } else if (path === '/api/clients/list') {
      body = { status: true, platform: 'windows', named_certs: devices };
    } else if (path === '/api/clients/update') {
      const payload = request.postDataJSON() as Record<string, unknown>;
      calls.updates.push(payload);
      const device = devices.find((candidate) => candidate.uuid === payload.uuid);
      const narrow = Object.keys(payload).every(
        (key) => key === 'uuid' || key === 'active_override_profile',
      );
      if (!device || (narrow && calls.rejectSwitch)) {
        await route.fulfill({ json: { status: false } });
        return;
      }
      if (typeof payload.name === 'string') device.name = payload.name;
      if (payload.config_overrides) device.config_overrides = payload.config_overrides as Overrides;
      if ('override_profiles' in payload) {
        device.override_profiles = (payload.override_profiles ?? {}) as Record<string, Overrides>;
      }
      if (typeof payload.active_override_profile === 'string') {
        device.active_override_profile = payload.active_override_profile;
        const stored = device.override_profiles?.[payload.active_override_profile];
        if (stored && narrow) device.config_overrides = stored;
      }
      body = narrow
        ? { status: true, profiles_updated: true }
        : { status: true, allow_sleep_updated: true, profiles_updated: true };
    } else if (path === '/api/clients/hdr-profiles') {
      body = { status: true, profiles: [] };
    } else if (path === '/api/display-devices') {
      body = [];
    } else if (path === '/api/clients/display-layout') {
      body = { version: 1, placements: {} };
    } else if (path === '/api/apps') {
      body = { apps: [] };
    }
    await route.fulfill({ json: body });
  });

  return calls;
}

function row(page: Page, name: string) {
  return page
    .locator('.device-row')
    .filter({ has: page.getByRole('heading', { name, exact: true }) });
}

test('the row switch sends only the profile choice and shows the host state after refresh', async ({
  page,
}) => {
  const calls = await installFixture(page, [twoProfileDevice(), plainDevice()]);
  await page.goto('/v2/devices');
  const alpha = row(page, 'Living room');
  const group = alpha.getByRole('radiogroup', { name: 'Override profile' });
  await expect(group.getByRole('radio', { name: 'Gaming' })).toBeChecked();
  await expect(group.getByRole('radio', { name: 'Movie' })).not.toBeChecked();
  await expect(alpha).toContainText('Active profile: Gaming');
  await expect(alpha).toContainText('applies from the next launch or resume');
  await page.screenshot({ path: join(screenshotDirectory, 'profile-row-before.png') });

  await group.getByRole('radio', { name: 'Movie' }).click();

  await expect(group.getByRole('radio', { name: 'Movie' })).toBeChecked();
  await expect(group.getByRole('radio', { name: 'Gaming' })).not.toBeChecked();
  await expect(alpha).toContainText('Active profile: Movie');
  await expect(page.getByText('Living room now uses the profile Movie.')).toBeVisible();
  expect(calls.updates).toEqual([{ uuid: 'alpha', active_override_profile: 'Movie' }]);
  await alpha.screenshot({ path: join(screenshotDirectory, 'profile-row-switch.png') });

  // The same profile again is not a request.
  await group.getByRole('radio', { name: 'Movie' }).click();
  expect(calls.updates).toHaveLength(1);
});

test('the row switch is keyboard operable and stays within a phone width', async ({ page }) => {
  const calls = await installFixture(page, [twoProfileDevice()]);
  await page.setViewportSize({ width: 390, height: 900 });
  await page.goto('/v2/devices');
  const alpha = row(page, 'Living room');
  await alpha.getByRole('radio', { name: 'Gaming' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(alpha.getByRole('radio', { name: 'Movie' })).toBeChecked();
  expect(calls.updates).toEqual([{ uuid: 'alpha', active_override_profile: 'Movie' }]);
  // Focus returns to the control once the request finishes.
  await expect(alpha.getByRole('radio', { name: 'Movie' })).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  await page.screenshot({ path: join(screenshotDirectory, 'profile-row-mobile.png') });
});

test('a rejected switch reports the failure and keeps showing the host profile', async ({
  page,
}) => {
  const calls = await installFixture(page, [twoProfileDevice()], { rejectSwitch: true });
  await page.goto('/v2/devices');
  const alpha = row(page, 'Living room');
  await alpha.getByRole('radio', { name: 'Movie' }).click();
  await expect(page.getByRole('alert')).toContainText('did not switch the override profile');
  await expect(alpha.getByRole('radio', { name: 'Gaming' })).toBeChecked();
  await expect(alpha.getByRole('radio', { name: 'Movie' })).not.toBeChecked();
  expect(calls.updates).toHaveLength(1);
});

test('more than four profiles use a labelled select', async ({ page }) => {
  const device = twoProfileDevice();
  device.override_profiles = Object.fromEntries(
    ['One', 'Two', 'Three', 'Four', 'Five'].map((name) => [
      name,
      { dd_virtual_display_scale: '100' },
    ]),
  );
  device.active_override_profile = 'One';
  const calls = await installFixture(page, [device]);
  await page.goto('/v2/devices');
  const alpha = row(page, 'Living room');
  await expect(alpha.getByRole('radiogroup')).toHaveCount(0);
  const select = alpha.getByLabel('Override profile');
  await expect(select).toHaveValue('One');
  await select.selectOption('Three');
  await expect(select).toHaveValue('Three');
  expect(calls.updates).toEqual([{ uuid: 'alpha', active_override_profile: 'Three' }]);
});

test('a device without profiles shows no switch', async ({ page }) => {
  await installFixture(page, [plainDevice(), twoProfileDevice()]);
  await page.goto('/v2/devices');
  await expect(page.locator('.device-row')).toHaveCount(2);
  const bedroom = row(page, 'Bedroom');
  await expect(bedroom).toBeVisible();
  await expect(bedroom.getByRole('radiogroup')).toHaveCount(0);
  await expect(bedroom.getByText('Override profile', { exact: true })).toHaveCount(0);
  await expect(bedroom.getByText(/Active profile/)).toHaveCount(0);
  await expect(page.getByRole('radiogroup')).toHaveCount(1);
});

test('saving a new profile from the editor sends one consistent set of fields', async ({
  page,
}) => {
  const calls = await installFixture(page, [plainDevice()]);
  await page.goto('/v2/devices');
  await row(page, 'Bedroom').getByRole('button', { name: 'Edit device' }).click();
  const profiles = page.locator('.client-profiles');
  await expect(profiles.getByRole('heading', { name: 'Override profiles' })).toBeVisible();
  await expect(profiles.getByLabel('Profile being edited')).toHaveValue('');

  await profiles.getByRole('button', { name: 'Save as new profile' }).click();
  const name = profiles.getByLabel('Profile name');
  await name.fill('a'.repeat(65));
  await expect(profiles.getByText('Use at most 64 bytes.')).toBeVisible();
  await expect(profiles.getByRole('button', { name: 'Save profile' })).toBeDisabled();
  await name.fill('  Couch  ');
  await profiles.getByRole('button', { name: 'Save profile' }).click();

  await expect(profiles.getByLabel('Profile being edited')).toHaveValue('Couch');
  await expect(profiles).toContainText('Active: Couch');
  await profiles.screenshot({ path: join(screenshotDirectory, 'profile-editor-section.png') });

  await page.getByRole('button', { name: 'Save device', exact: true }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  const payload = calls.updates[0]!;
  expect(payload).toMatchObject({
    uuid: 'beta',
    config_overrides: { dd_configuration_option: 'ensure_only_display' },
    override_profiles: { Couch: { dd_configuration_option: 'ensure_only_display' } },
    active_override_profile: 'Couch',
  });
  expect((payload.override_profiles as Record<string, unknown>).Couch).toEqual(
    payload.config_overrides,
  );
});

test('choosing another profile in the editor loads it and saves the active map with it', async ({
  page,
}) => {
  const calls = await installFixture(page, [twoProfileDevice()]);
  await page.goto('/v2/devices');
  await row(page, 'Living room').getByRole('button', { name: 'Edit device' }).click();
  const profiles = page.locator('.client-profiles');
  await expect(profiles.getByLabel('Profile being edited')).toHaveValue('Gaming');

  await profiles.getByLabel('Profile being edited').selectOption('Movie');
  await page.getByRole('button', { name: 'Save device', exact: true }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toMatchObject({
    uuid: 'alpha',
    config_overrides: { dd_configuration_option: 'verify_only', dd_virtual_display_scale: '150' },
    override_profiles: {
      Gaming: { dd_configuration_option: 'ensure_active' },
      Movie: { dd_configuration_option: 'verify_only', dd_virtual_display_scale: '150' },
    },
    active_override_profile: 'Movie',
  });
});

test('rename and delete update the collection, and delete asks first', async ({ page }) => {
  const calls = await installFixture(page, [twoProfileDevice()]);
  await page.goto('/v2/devices');
  await row(page, 'Living room').getByRole('button', { name: 'Edit device' }).click();
  const profiles = page.locator('.client-profiles');

  await profiles.getByRole('button', { name: 'Rename profile' }).click();
  const name = profiles.getByLabel('Profile name');
  await expect(name).toHaveValue('Gaming');
  await name.fill('Movie');
  await expect(profiles.getByText('A profile with this name already exists.')).toBeVisible();
  await name.fill('Arcade');
  await name.press('Enter');
  await expect(profiles.getByLabel('Profile being edited')).toHaveValue('Arcade');

  await profiles.getByRole('button', { name: 'Delete profile' }).click();
  const dialog = page.getByRole('dialog', { name: 'Delete profile Arcade?' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(profiles.getByLabel('Profile being edited')).toHaveValue('Arcade');
  expect(calls.updates).toHaveLength(0);

  await profiles.getByRole('button', { name: 'Delete profile' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(profiles.getByLabel('Profile being edited')).toHaveValue('');

  await page.getByRole('button', { name: 'Save device', exact: true }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toMatchObject({
    uuid: 'alpha',
    config_overrides: { dd_configuration_option: 'ensure_active' },
    override_profiles: {
      Movie: { dd_configuration_option: 'verify_only', dd_virtual_display_scale: '150' },
    },
    active_override_profile: '',
  });
  expect(Object.keys(calls.updates[0]!.override_profiles as object)).toEqual(['Movie']);
});

test('a device that never had profiles saves without the profile keys', async ({ page }) => {
  const calls = await installFixture(page, [plainDevice()]);
  await page.goto('/v2/devices');
  await row(page, 'Bedroom').getByRole('button', { name: 'Edit device' }).click();
  await page.getByRole('button', { name: 'Save device', exact: true }).click();
  await expect.poll(() => calls.updates.length).toBe(1);
  expect(calls.updates[0]).toHaveProperty('config_overrides');
  expect(calls.updates[0]).not.toHaveProperty('override_profiles');
  expect(calls.updates[0]).not.toHaveProperty('active_override_profile');
});
