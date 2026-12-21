// UI-only validation with a synthetic two-contract preview.
module.exports = ({ origin, cookies, mount }) =>
  mount({
    origin,
    cookies,
    entry: `import {TripReservation} from '@/features/accounting/TripReservation'
render(<TripReservation url="/reservation-preview" number="12" />)`,
  }, async ({ page, expect }) => {
    const portions = [
      { contractId: 'a', contractNumber: '1', amountRials: '100' },
      { contractId: 'b', contractNumber: '2', amountRials: '200' },
    ];
    await page.route('**/reservation-preview*', route => route.fulfill({ json: { data: {
      editable: true, portions, sources: [], movements: [], history: [],
      defaults: portions.map(row => ({ ...row, order: [] })),
    } } }));
    await page.goto('/dashboard/accounting/test');
    await page.getByRole('button', { name: 'رزرو پیش‌دریافت' }).click();
    const fields = page.getByRole('textbox', { name: 'مبلغ رزرو (تومان)' });
    await fields.first().fill('۱۱');
    await fields.last().fill('۱۱');
    await expect(fields.first()).toHaveAccessibleDescription(/مبلغ این قرارداد/);
    await expect(fields.last()).not.toHaveAttribute('aria-invalid', 'true');
    await fields.first().clear();
    await expect(fields.first()).toHaveValue('');
    await fields.first().fill('۱۰');
    await expect(fields.first()).not.toHaveAttribute('aria-invalid', 'true');
  });
