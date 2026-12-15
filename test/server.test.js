'use strict';
const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const { TOOLS, handle } = require('../index.js');

const call = (name, args) => {
  const r = handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
  assert.strictEqual(r.result.isError, false, JSON.stringify(r));
  return r.result.structuredContent;
};

test('tools/list exposes six documented read-only tools', () => {
  const r = handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  assert.strictEqual(r.result.tools.length, 6);
  for (const t of r.result.tools) {
    assert.ok(t.description.length > 40, t.name);
    assert.strictEqual(t.annotations.readOnlyHint, true);
    assert.strictEqual(t.annotations.destructiveHint, false);
  }
});

test('explain_risk_reasons scores, bands and explains signals', () => {
  const clean = call('explain_risk_reasons', { signals: {} });
  assert.strictEqual(clean.score, 0);
  assert.strictEqual(clean.band, 'low');
  assert.strictEqual(clean.recommendedAction, 'verified');
  const risky = call('explain_risk_reasons', { signals: { nameMismatch: true, selfieMismatch: true } });
  assert.strictEqual(risky.score, 65);
  assert.strictEqual(risky.band, 'high');
  assert.strictEqual(risky.recommendedAction, 'manual_review');
  assert.ok(risky.reasons.some(r => r.code === 'NAME_MISMATCH' && r.guidance.length > 10));
  assert.ok(/not compliance advice/.test(risky.disclaimer));
  assert.ok(/northstar-kyc-demo/.test(risky.note));
  const expired = call('explain_risk_reasons', { signals: { documentExpired: true } });
  assert.strictEqual(expired.recommendedAction, 'reject_or_redo');
});

test('reviewer_decision_checklist respects status transitions', () => {
  const out = call('reviewer_decision_checklist', { signals: { duplicateDocument: true }, status: 'manual_review' });
  assert.ok(out.checklist.length >= 5);
  assert.deepStrictEqual(out.allowedDecisions, ['redo_required', 'verified', 'rejected']);
  const terminal = call('reviewer_decision_checklist', { signals: {}, status: 'rejected' });
  assert.deepStrictEqual(terminal.allowedDecisions, []);
  assert.ok(/terminal/.test(terminal.note));
});

test('document_requirement_planner + verification_step_planner', () => {
  const plan = call('document_requirement_planner', { documentType: 'national_id', requireAddressProof: true, country: 'tw' });
  assert.strictEqual(plan.ok, true);
  assert.deepStrictEqual(plan.requiredSides, ['front', 'back', 'selfie', 'address_proof']);
  assert.strictEqual(plan.country, 'TW');
  assert.strictEqual(plan.uploadRules.maxFileMB, 25);
  const bad = call('document_requirement_planner', { documentType: 'library_card' });
  assert.strictEqual(bad.ok, false);
  const flow = call('verification_step_planner', { documentType: 'passport', hasProvider: false });
  assert.strictEqual(flow.steps.length, 6);
  assert.ok(flow.steps.some(s => /manual review/i.test(s.name + s.detail)));
  assert.ok(/not compliance advice/i.test(flow.disclaimer));
  const withProvider = call('verification_step_planner', { hasProvider: true });
  assert.ok(withProvider.steps.some(s => /Provider checks/.test(s.name)));
});

test('session_status_guide + audit_summary', () => {
  const g = call('session_status_guide', { status: 'redo_required' });
  assert.strictEqual(g.ok, true);
  assert.strictEqual(g.terminal, false);
  assert.deepStrictEqual(g.allowedNextStatuses, ['uploading', 'expired']);
  assert.ok(g.applicantMessage.length > 10);
  assert.strictEqual(call('session_status_guide', { status: 'nope' }).ok, false);
  const audit = call('audit_summary', { events: [
    { type: 'consent_captured', timestamp: '2026-12-15T10:00:00Z' },
    { type: 'document_uploaded', timestamp: '2026-12-15T10:01:00Z' },
    { type: 'decision', decision: 'verified', reviewer: 'ops-1', timestamp: '2026-12-15T10:05:00Z' },
  ] });
  assert.strictEqual(audit.eventCount, 3);
  assert.strictEqual(audit.byDecision.verified, 1);
  assert.deepStrictEqual(audit.gaps, []);
  const gappy = call('audit_summary', { events: [{ type: 'decision', decision: 'rejected' }] });
  assert.ok(gappy.gaps.length >= 2);
});

test('stdio protocol smoke: initialize + tools/list', async () => {
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'index.js')], { stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = [];
  proc.stdout.setEncoding('utf8');
  proc.stdout.on('data', d => lines.push(...d.split('\n').filter(Boolean)));
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
  proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
  await new Promise(r => setTimeout(r, 800));
  proc.kill();
  const msgs = lines.map(l => JSON.parse(l));
  assert.strictEqual(msgs[0].result.serverInfo.name, 'northstar-kyc-mcp');
  assert.ok(/No real identity verification/.test(msgs[0].result.instructions));
  assert.strictEqual(msgs[1].result.tools.length, 6);
});
