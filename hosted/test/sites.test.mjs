import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fwdCallFor, requestOf } from '../server/requests.mjs';
import { approvalRefusal, siteApprovalOf, siteCan, siteFwdCallFor, siteRequestOf } from '../server/sites.mjs';

const S = '/sites/prj_shop';
const F = '/projects/prj_shop/site';
const approval = {
  id: '00000000-0000-4000-8000-000000000001',
  surface: 'flowweb.app',
  action: 'publish',
  site_id: 'prj_shop',
  copy_id: 'c101',
  content_hash: 'a'.repeat(64),
  approver: 'admin@example.com',
  approver_role: 'admin',
  method: 'totp',
  step_up_at: '2026-11-30T10:00:00Z',
  approved_at: '2026-11-30T10:00:05Z',
  expires_at: '2026-11-30T11:00:05Z',
};
const publish = { kind: 'site.publish', flow: 'all', draft_id: 'prj_shop', created_by: 'admin@example.com', payload: { target: 'prp_1', approval } };

test('the four plain site requests, reached through the one request mapper', () => {
  assert.deepEqual(requestOf('POST', `${S}/playgrounds`, { owner: 'x@example.com' }), { kind: 'site.playground', flow: 'all', draft_id: 'prj_shop', payload: {} });
  assert.deepEqual(requestOf('POST', `${S}/playgrounds/c9/reset`, {}).payload, { copy_id: 'c9' });
  assert.deepEqual(requestOf('POST', `${S}/proposals`, { copy_id: 'c9', title: ' Banner ', note: ' why ', by: 'x' }).payload, { copy_id: 'c9', title: 'Banner', note: 'why' });
  assert.deepEqual(requestOf('POST', `${S}/proposals/prp_1/comments`, { text: ' ok ' }).payload, { proposal: 'prp_1', text: 'ok' });
  assert.equal(requestOf('GET', `${S}/proposals`, {}), null);
  assert.equal(requestOf('POST', `${S}/playgrounds/c9/publish`, {}), null);
});

test('bad input is refused with a reason', () => {
  assert.ok(siteRequestOf('POST', `${S}/proposals`, { copy_id: 'c9' }).error);
  assert.ok(siteRequestOf('POST', `${S}/proposals`, { title: 'x' }).error);
  assert.ok(siteRequestOf('POST', `${S}/proposals`, { copy_id: 'c9', title: 'x'.repeat(121) }).error);
  assert.ok(siteRequestOf('POST', `${S}/proposals/prp_1/comments`, { text: '  ' }).error);
  assert.ok(siteRequestOf('POST', '/sites/bad%20id/playgrounds', {}).error);
});

test('publish and undo are approvals, never plain requests', () => {
  assert.equal(requestOf('POST', `${S}/proposals/prp_1/publish`, { approval }), null);
  assert.deepEqual(siteApprovalOf('POST', `${S}/proposals/prp_1/publish`), { site: 'prj_shop', action: 'publish', target: 'prp_1' });
  assert.deepEqual(siteApprovalOf('POST', `${S}/releases/rel_0001/restore`), { site: 'prj_shop', action: 'undo', target: 'rel_0001' });
  assert.equal(siteApprovalOf('POST', `${S}/releases/rel_0001/publish`), null);
  assert.equal(siteApprovalOf('GET', `${S}/proposals/prp_1/publish`), null);
});

test('the relay stamps who asked, and passes on only an approval that matches the request', () => {
  const by = { flow: 'all', draft_id: 'prj_shop', created_by: 'Helper@Example.com' };
  assert.deepEqual(fwdCallFor({ ...by, kind: 'site.playground', payload: {} }), { method: 'POST', path: `${F}/playgrounds`, body: { owner: 'helper@example.com' } });
  assert.deepEqual(fwdCallFor({ ...by, kind: 'site.reset', payload: { copy_id: 'c9' } }).body, { by: 'helper@example.com' });
  assert.deepEqual(fwdCallFor({ ...by, kind: 'site.propose', payload: { copy_id: 'c9', title: 'Banner', note: '', by: 'boss@example.com' } }).body, { copy_id: 'c9', title: 'Banner', note: '', by: 'helper@example.com', role: 'helper' });
  assert.deepEqual(fwdCallFor({ ...by, kind: 'site.comment', payload: { proposal: 'prp_1', text: 'ok' } }), { method: 'POST', path: `${F}/proposals/prp_1/comments`, body: { text: 'ok', by: 'helper@example.com' } });
  assert.deepEqual(fwdCallFor(publish), { method: 'POST', path: `${F}/proposals/prp_1/publish`, body: { approval } });
  const undo = { ...publish, kind: 'site.undo', payload: { target: 'rel_0001', approval: { ...approval, action: 'undo' } } };
  assert.equal(siteFwdCallFor(undo).path, `${F}/releases/rel_0001/restore`);
  for (const bad of [
    { ...publish, draft_id: 'prj_other' },
    { ...publish, created_by: 'helper@example.com' },
    { ...publish, created_by: '' },
    { ...publish, payload: { target: 'prp_1' } },
    { ...publish, payload: { target: 'prp_1', approval: { ...approval, surface: 'elsewhere' } } },
    { ...publish, payload: { target: 'prp_1', approval: { ...approval, content_hash: '' } } },
    { ...publish, kind: 'site.undo' },
    { ...publish, kind: 'site.delete' },
  ])
    assert.equal(siteFwdCallFor(bad), null);
});

test('roles and refusals in plain words', () => {
  assert.ok(siteCan('helper', 'site_propose') && !siteCan('helper', 'site_publish') && !siteCan('viewer', 'site_propose'));
  assert.ok(siteCan('viewer', 'site_comment') && siteCan('admin', 'site_publish') && !siteCan('admin', 'nothing'));
  assert.equal(approvalRefusal('FW2FA').code, 'step_up');
  assert.equal(approvalRefusal('FWSLF').status, 403);
  assert.equal(approvalRefusal('XX000').status, 500);
});

test('asking for a change in plain words lands on the asker\'s own playground', () => {
  const asked = requestOf('POST', `${S}/ask`, { text: ' Make the banner green ', copy_id: 'c900', by: 'x@example.com', role: 'owner' });
  assert.deepEqual(asked, { kind: 'site.ask', flow: 'all', draft_id: 'prj_shop', payload: { text: 'Make the banner green' } });
  assert.ok(siteRequestOf('POST', `${S}/ask`, { text: '  ' }).error);
  assert.ok(siteRequestOf('POST', `${S}/ask`, { text: 'x'.repeat(2001) }).error);
  assert.equal(siteRequestOf('GET', `${S}/ask`, {}), null);
  const call = fwdCallFor({ ...asked, created_by: 'Helper@Example.com' });
  assert.deepEqual(call, { method: 'POST', path: `${F}/ask`, body: { text: 'Make the banner green', by: 'helper@example.com', role: 'helper' } });
  assert.equal(siteFwdCallFor({ ...asked, created_by: '' }), null);
  assert.equal(siteFwdCallFor({ ...asked, payload: {}, created_by: 'x@example.com' }), null);
});
