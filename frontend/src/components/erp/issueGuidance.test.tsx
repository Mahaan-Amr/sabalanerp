import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ErpInlineState } from './index';
import { issueGuidance } from './issueGuidance';

test('notices keep the reason, explicit guidance and local action', () => {
  const html = renderToStaticMarkup(<ErpInlineState kind="stale" title="مغایرت تاریخ"
    guidance="تاریخ‌ها را بررسی کنید." destination={{id:'dates',label:'اصلاح تاریخ'}} />);
  for(const label of ['مغایرت تاریخ','تاریخ‌ها را بررسی کنید.','اصلاح تاریخ','type="button"']) assert.ok(html.includes(label));
  assert.doesNotMatch(html,/راهنمای پیگیری/);
});
test('existing action remains unique, including when disabled', () => {
  const html = renderToStaticMarkup(<ErpInlineState kind="error" title="نتیجه ثبت مشخص نیست"
    action={{label:'بررسی سابقه',disabled:true,onClick:()=>assert.fail()}} />);
  assert.match(html,/درخواست تازه ثبت نکنید/);
  assert.match(html,/disabled/);
  assert.equal(html.match(/<button/g)?.length,1);
});
test('messages cannot supply links or retry a write', () => {
  const html = renderToStaticMarkup(<ErpInlineState kind="error" title="https://invalid.example/name" />);
  assert.doesNotMatch(html,/href=|submit/);
  assert.match(html,/راهنمای پیگیری/);
});
test('loading, successful, empty and informational messages remain quiet', () => {
  for (const kind of ['success','empty','stale','permission'] as const) {
    assert.equal(issueGuidance(kind,'در حال دریافت اطلاعات'),undefined);
  }
  assert.ok(issueGuidance('permission','دسترسی ندارید'));
  assert.ok(issueGuidance('stale','دریافت وضعیت تازه انجام نشد.'));
});
