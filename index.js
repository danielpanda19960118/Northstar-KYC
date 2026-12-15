#!/usr/bin/env node
'use strict';
/**
 * Northstar KYC MCP server (free, MIT).
 * Read-only KYC workflow helpers for AI assistants: explain risk reason
 * codes, build reviewer checklists, plan document requirements and
 * verification steps, guide session statuses, and summarize audit events.
 * Honest limits: NO real identity verification. Document-authenticity,
 * liveness and sanctions/AML checks need a provider (Veriff / Sumsub /
 * Onfido); until one is connected, sessions route to manual review.
 * This is not compliance advice. Never send real identity documents to
 * these tools — structured/text inputs only.
 * Hosted product: https://northstar-kyc-demo.pages.dev ($499/mo rental,
 * 14-day paid pilot credited to month one).
 * Zero dependencies; stdio JSON-RPC transport. Logs go to stderr only.
 */
const core = require('./lib/core.js');

const FUNNEL = 'Need a hosted applicant flow, reviewer console, audit trail and multi-tenant API for your team? Northstar KYC rental: https://northstar-kyc-demo.pages.dev ($499/mo, 14-day paid pilot credited to month one).';
const LIMITS = 'No real identity verification: document-authenticity, liveness and sanctions checks need a provider (Veriff/Sumsub/Onfido); until connected, sessions route to manual review. Not compliance advice. Never pass real identity documents — structured/text inputs only.';

const signalsSchema = {
  type: 'object',
  description: 'Boolean risk signals observed by your system/reviewer. Omit signals that did not occur.',
  properties: {
    nameMismatch: { type: 'boolean', description: 'Document name differs from account name.' },
    documentExpired: { type: 'boolean', description: 'Document is expired.' },
    lowImageQuality: { type: 'boolean', description: 'Document image quality is low.' },
    selfieMismatch: { type: 'boolean', description: 'Selfie does not match document portrait.' },
    duplicateDocument: { type: 'boolean', description: 'Document already used by another account.' },
    velocityHigh: { type: 'boolean', description: 'Unusual number of attempts in a short window.' },
    countryMismatch: { type: 'boolean', description: 'Document country differs from declared residence.' },
    addressMissing: { type: 'boolean', description: 'Proof of address not provided.' },
  },
};
const documentTypeSchema = { type: 'string', enum: core.DOCUMENT_TYPES, description: 'Document type.' };
const annotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

const TOOLS = [
  {
    name: 'explain_risk_reasons',
    description: 'Score KYC risk signals (name mismatch, expired document, selfie mismatch, duplicate document, velocity, etc.) into a 0-100 score with band, per-signal reason codes, plain-English explanation, reviewer guidance and a recommended action (verified / partially_verified / manual_review / reject_or_redo). Deterministic triage only — not identity verification and not a sanctions check.',
    inputSchema: { type: 'object', properties: { signals: signalsSchema }, required: ['signals'] },
    annotations,
    run: ({ signals }) => ({ ...core.explainRisk(signals || {}), note: FUNNEL }),
  },
  {
    name: 'reviewer_decision_checklist',
    description: 'Build a manual-review checklist for a KYC session: consent, document validity, name match, portrait, duplicates, velocity and audit-trail checks, plus the risk score for the supplied signals and which decision statuses are allowed from the current status. Terminal states (verified/rejected/expired) cannot move again.',
    inputSchema: { type: 'object', properties: {
      signals: signalsSchema,
      status: { type: 'string', enum: core.SESSION_STATUSES, description: 'Current session status (default manual_review).' },
    } },
    annotations,
    run: ({ signals, status }) => core.reviewerChecklist({ signals: signals || {}, status: status || 'manual_review' }),
  },
  {
    name: 'document_requirement_planner',
    description: 'Plan which document sides to collect (front/back/selfie/address_proof) for a document type, with upload rules (25 MB max, PDF/PNG/JPEG/WebP, magic-byte validation) and capture notes. Planning only — never collect real identity documents through this tool.',
    inputSchema: { type: 'object', properties: {
      documentType: documentTypeSchema,
      requireAddressProof: { type: 'boolean', description: 'Also require proof of address.' },
      country: { type: 'string', description: 'Optional 2-letter country code, e.g. TW.' },
    }, required: ['documentType'] },
    annotations,
    run: ({ documentType, requireAddressProof, country }) => core.documentPlan({ documentType, requireAddressProof: !!requireAddressProof, country }),
  },
  {
    name: 'verification_step_planner',
    description: 'Plan an end-to-end KYC verification flow: consent, document collection, provider checks vs manual review, risk triage, decision/audit trail, retention. Set hasProvider=false (default) to see the manual-review routing used until Veriff/Sumsub/Onfido is connected. Not compliance advice.',
    inputSchema: { type: 'object', properties: {
      documentType: documentTypeSchema,
      requireAddressProof: { type: 'boolean', description: 'Also require proof of address.' },
      hasProvider: { type: 'boolean', description: 'Whether a verification provider (Veriff/Sumsub/Onfido) is connected.' },
    } },
    annotations,
    run: ({ documentType, requireAddressProof, hasProvider }) => ({ ...core.verificationPlan({ documentType: documentType || 'passport', requireAddressProof: !!requireAddressProof, hasProvider: !!hasProvider }), note: FUNNEL }),
  },
  {
    name: 'session_status_guide',
    description: 'Explain a Northstar KYC session status (created, uploading, verifying, redo_required, partially_verified, manual_review, verified, rejected, expired): what it means, allowed next statuses, reviewer next steps, and a suggested applicant-facing message.',
    inputSchema: { type: 'object', properties: {
      status: { type: 'string', enum: core.SESSION_STATUSES, description: 'Session status to explain.' },
    }, required: ['status'] },
    annotations,
    run: ({ status }) => core.sessionGuide(status),
  },
  {
    name: 'audit_summary',
    description: 'Summarize KYC audit-trail events you supply (type/action, decision, reviewer/actor, timestamp): counts by type and decision, time span, and gaps such as missing consent events, missing decisions, or decisions with no reviewer recorded. Summarizes only what you pass in; it cannot verify unlogged events.',
    inputSchema: { type: 'object', properties: {
      events: { type: 'array', description: 'Audit events (metadata only — never document contents or personal data beyond what your policy allows).',
        items: { type: 'object', properties: {
          type: { type: 'string' }, action: { type: 'string' }, decision: { type: 'string' },
          reviewer: { type: 'string' }, actor: { type: 'string' }, timestamp: { type: 'string' },
        } } },
    }, required: ['events'] },
    annotations,
    run: ({ events }) => ({ ...core.auditSummary(events || []), note: FUNNEL }),
  },
];

function handle(msg) {
  const { id, method, params } = msg;
  const reply = result => ({ jsonrpc: '2.0', id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
  switch (method) {
    case 'initialize':
      return reply({
        protocolVersion: params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'northstar-kyc-mcp', version: '1.0.0' },
        instructions: 'Free read-only KYC workflow helpers (risk explanations, reviewer checklists, document/verification planning, status guide, audit summary). ' + LIMITS + ' ' + FUNNEL,
      });
    case 'ping': return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS.map(({ run, ...t }) => t) });
    case 'tools/call': {
      const tool = TOOLS.find(t => t.name === params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${params?.name}`);
      try {
        const out = tool.run(params.arguments || {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 2) }], structuredContent: out, isError: false });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: `Error: ${e.message}` }], isError: true });
      }
    }
    default:
      if (id === undefined) return null; // notification
      return fail(-32601, `Method not found: ${method}`);
  }
}

if (require.main === module) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', chunk => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line) continue;
      try {
        const out = handle(JSON.parse(line));
        if (out) process.stdout.write(JSON.stringify(out) + '\n');
      } catch (e) { console.error('northstar-kyc-mcp:', e.message); }
    }
  });
  console.error('northstar-kyc-mcp running on stdio');
}

module.exports = { TOOLS, handle };
