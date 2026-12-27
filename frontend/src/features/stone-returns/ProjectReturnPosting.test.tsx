import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import test from 'node:test';
import assert from 'node:assert/strict';
import { ProjectReturnPosting } from './ProjectReturnPosting';
import type { ProjectReturnAllocationReview } from './projectReturnAllocationApi';

test('views voucher, tax reference, Persian date and exact toman credit without write controls', () => {
  const review = { items: [], postings: [{ kind: 'POST', draftId: 'draft', id: 'posting',
    createdAt: '2026-10-01', amountRials: '1234', reason: '', documents: [{ voucherId: 'voucher-512',
      number: 512, status: 'POSTED', tax: { serial: 'return-note', reference: 'sale-tax', status: 'QUEUED', externalId: null } }] }],
  } as unknown as ProjectReturnAllocationReview;
  const html = renderToStaticMarkup(<ProjectReturnPosting review={review} disabled={false} reload={() => {}} />);
  for (const text of ['۱۲۳٫۴ تومان', '۱۴۰۵', '۵۱۲', 'voucher-512', 'return-note', 'sale-tax', 'QUEUED']) assert.ok(html.includes(text), text);
  assert.doesNotMatch(html, /لغو کامل|ریال/);
});

test('shows blocked settlement and prevents confirmation when the preview failed', () => {
  const review = { items: [], draft: {id:'draft'}, canFinalize:true, settlementPreview:{groups:[],message:'تطبیق لازم است'},
    options:[] } as unknown as ProjectReturnAllocationReview;
  const html = renderToStaticMarkup(<ProjectReturnPosting review={review} disabled={false} reload={()=>{}} />);
  assert.doesNotMatch(html,/ثبت قطعی/);
  const blocked = renderToStaticMarkup(<ProjectReturnPosting review={{...review,settlementPreview:undefined,
    financialBlock:'موجودی مرجوعی رزرو فعال دارد.'}} disabled={false} reload={()=>{}} />);
  assert.match(blocked,/موجودی مرجوعی رزرو فعال دارد/);
  assert.doesNotMatch(blocked,/ثبت قطعی/);
});
