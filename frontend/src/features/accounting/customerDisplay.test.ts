import test from 'node:test';
import assert from 'node:assert/strict';
import { accountText, evidenceText, movementCaption } from './customerDisplay';

test('financial captions hide generated references and retain useful receipt and cheque numbers', () => {
  const uuid = 'e0022698-4b39-4895-bd5f-e4971b95ad38';
  for (const voucher of ['ACC-'+uuid, 'ACC-2026-'+uuid]) {
    assert.equal(accountText('دریافت · سند '+voucher), 'دریافت');
    assert.equal(movementCaption({label:'دریافت', voucher, receipt:'123', cheque:'004'}).detail, 'رسید ۱۲۳ · چک ۰۰۴');
  }
});
test('linked logistics number takes precedence over the generated trip label', () => {
  assert.deepEqual(movementCaption({label:'فروش · TRIP-2-1',dispatchNumber:'12',project:'قمشه',contract:'100904'}, 'B-1'),
    {title:'فروش · فاکتور خروج ۱۲',detail:'پروژه قمشه · قرارداد ۱۰۰۹۰۴ · بارنامه ۱'});
  assert.equal(accountText('TRIP-2-1'), 'فاکتور خروج ۲');
});

test('evidence resolves only known contract keys without changing source text', () => {
  const id = 'cmxyioae500m3ie0v074c8jco';
  assert.equal(evidenceText('ثبت فروش قرارداد '+id, [{id,contractNumber:'100904'}]), 'ثبت فروش قرارداد ۱۰۰۹۰۴');
});
