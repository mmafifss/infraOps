import { expect, test } from '@playwright/test';

test.describe('InfraOps Hub E2E Smoke (T-408 & T-409)', () => {
  test('login, create asset, create monitor, create incident, and verify mobile viewport', async ({
    page,
  }) => {
    const email = process.env.SEED_ADMIN_EMAIL ?? 'admin@infraops.local';
    const password = process.env.SEED_ADMIN_PASSWORD ?? 'ChangeMe123!';

    await page.goto('/login');
    await page.getByPlaceholder('admin@infraops.local').fill(email);
    await page.getByPlaceholder('••••••••').fill(password);
    await page.getByRole('button', { name: 'Masuk' }).click();

    await expect(page).toHaveURL(/\/$/);
    await expect(page.getByText('Dashboard Overview')).toBeVisible();

    // Create Asset
    await page.getByRole('link', { name: 'Aset' }).click();
    await page.getByRole('button', { name: 'Tambah Aset' }).click();
    await page.getByPlaceholder('Hostname *').fill('e2e-srv-01');
    await page.getByRole('button', { name: 'Simpan Aset' }).click();
    await expect(page.getByText('e2e-srv-01')).toBeVisible();

    // Create Monitor
    await page.getByRole('link', { name: 'Monitor' }).click();
    await page.getByRole('button', { name: 'Tambah Monitor' }).click();
    await page.getByPlaceholder('Nama Monitor *').fill('E2E HTTP Check');
    await page.getByPlaceholder('Target (URL / Host / IP) *').fill('https://example.com');
    await page.getByRole('button', { name: 'Simpan' }).click();
    await expect(page.getByText('E2E HTTP Check')).toBeVisible();

    // Create Incident
    await page.getByRole('link', { name: 'Insiden' }).click();
    await page.getByRole('button', { name: 'Buat Insiden' }).click();
    await page.getByPlaceholder('Judul Insiden *').fill('E2E Test Incident');
    await page.getByRole('button', { name: 'Simpan' }).click();
    await expect(page.getByText('E2E Test Incident')).toBeVisible();

    // Mobile responsiveness check (390px)
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/');
    await expect(page.getByLabel('Buka menu')).toBeVisible();
  });
});
