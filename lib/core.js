'use strict';
/**
 * Northstar KYC core logic (free MCP subset).
 * Adapted from the Northstar KYC product's shared/kyc-core.js: session
 * statuses/transitions, document types, deterministic risk scoring with
 * reason codes, and applicant validation — repackaged as read-only
 * workflow helpers for AI assistants.
 *
 * Honest limits: this performs NO real identity verification. Document
 * authenticity, liveness and sanctions/AML checks require a provider
 * (Veriff / Sumsub / Onfido); until one is connected, sessions route to
 * manual review. Nothing here is compliance advice. Never feed real
 * identity documents into these tools — structured/text inputs only.
 */
(function (root, factory) { const api = factory(); if (typeof module !== 'undefined' && module.exports) module.exports = api; root.KycCore = api; })(typeof self !== 'undefined' ? self : this, function () {
  const SESSION_STATUSES = ['created', 'uploading', 'verifying', 'redo_required', 'partially_verified', 'manual_review', 'verified', 'rejected', 'expired'];
  const DOCUMENT_TYPES = ['passport', 'national_id', 'drivers_license', 'residence_permit'];
  const DOCUMENT_SIDES = ['front', 'back', 'selfie', 'address_proof'];
  const MAX_FILE_BYTES = 25 * 1024 * 1024;
  const ALLOWED_MIME_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp'];

  const TRANSITIONS = {
    created: ['uploading', 'expired'],
    uploading: ['verifying', 'expired'],
    verifying: ['redo_required', 'partially_verified', 'manual_review', 'verified', 'rejected'],
    redo_required: ['uploading', 'expired'],
    partially_verified: ['uploading', 'manual_review', 'verified', 'rejected'],
    manual_review: ['redo_required', 'verified', 'rejected'],
    verified: [], rejected: [], expired: [],
  };
  const STATUS_GUIDE = {
    created: { meaning: 'Session created; applicant has not uploaded anything yet.', nextSteps: ['Send the applicant the secure upload link.', 'Confirm consent was captured before any document processing.'], applicantMessage: 'Please start your verification by uploading your document.' },
    uploading: { meaning: 'Applicant is uploading document images/files.', nextSteps: ['Wait for upload to finish; check file type/size rules if it stalls.', 'Do not review partial uploads.'], applicantMessage: 'Upload in progress — please keep this page open.' },
    verifying: { meaning: 'Automated checks are running (or queued for manual review if no provider is connected).', nextSteps: ['Wait for checks to complete.', 'If no verification provider is connected, expect this to route to manual_review.'], applicantMessage: 'We are checking your documents; this usually takes a few minutes.' },
    redo_required: { meaning: 'Something was unreadable or incomplete; applicant must re-upload.', nextSteps: ['Tell the applicant exactly which side/document to redo and why.', 'Give capture tips: flat surface, no glare, all corners visible.'], applicantMessage: 'One of your uploads could not be read. Please retake it in good light with all corners visible.' },
    partially_verified: { meaning: 'Core identity checks passed but something optional (e.g. proof of address) is missing.', nextSteps: ['Request the missing item, or approve with a documented risk acceptance.', 'Record who accepted the partial state and why.'], applicantMessage: 'Almost done — we still need one more item to finish your verification.' },
    manual_review: { meaning: 'A human reviewer must decide: approve, request a redo, or reject.', nextSteps: ['Open the reviewer checklist and work through each risk reason.', 'Record the decision and rationale in the audit trail.'], applicantMessage: 'Your verification is with our review team; we will update you shortly.' },
    verified: { meaning: 'Terminal: identity verified. This state cannot move again.', nextSteps: ['No further action; keep the audit record for your retention period.'], applicantMessage: 'You are verified. Thank you!' },
    rejected: { meaning: 'Terminal: verification rejected. This state cannot move again; a new session is required to retry.', nextSteps: ['Give the applicant a clear, non-accusatory reason category and any appeal path.', 'Do not silently flip a rejected session to verified.'], applicantMessage: 'We could not verify your identity with the documents provided.' },
    expired: { meaning: 'Terminal: session timed out before completion.', nextSteps: ['Create a fresh session/link if the applicant still needs verification.'], applicantMessage: 'This verification link has expired. Please request a new one.' },
  };
  const canTransition = (from, to) => (TRANSITIONS[from] || []).includes(to);
  const isTerminal = s => s === 'verified' || s === 'rejected' || s === 'expired';

  // --- Risk scoring (same weights/reason codes as the product) --------------
  const SIGNAL_DEFS = {
    nameMismatch: [35, 'NAME_MISMATCH', 'Document name differs from account name', 'Compare legal name spellings (order, middle names, transliteration) before escalating; ask the applicant to confirm their legal name.'],
    documentExpired: [40, 'DOC_EXPIRED', 'Document is expired', 'Request a renewed, in-date document; do not approve on an expired document unless your policy explicitly allows it.'],
    lowImageQuality: [15, 'LOW_QUALITY', 'Document image quality is low', 'Ask for a retake: flat surface, even light, no glare, all four corners visible, no screenshots of screens.'],
    selfieMismatch: [30, 'SELFIE_MISMATCH', 'Selfie does not match document portrait', 'Escalate to manual review; a liveness/face-match provider (Veriff/Sumsub/Onfido) is needed for a defensible decision.'],
    duplicateDocument: [45, 'DUPLICATE_DOC', 'Document already used by another account', 'Hold approval, check for account-recovery or family-sharing explanations, and escalate per your fraud policy.'],
    velocityHigh: [20, 'VELOCITY', 'Unusual number of attempts in a short window', 'Rate-limit further attempts and review the attempt history before allowing another try.'],
    countryMismatch: [10, 'COUNTRY_MISMATCH', 'Document country differs from declared residence', 'Common for expats; ask for proof of address in the declared country instead of rejecting outright.'],
    addressMissing: [10, 'ADDRESS_MISSING', 'Proof of address not provided', 'Request a recent utility bill/bank statement, or record a documented partial-verification decision.'],
  };
  function scoreRisk(signals = {}) {
    const reasons = []; let score = 0;
    for (const [key, [points, code, label, guidance]] of Object.entries(SIGNAL_DEFS)) {
      if (signals[key]) { score += points; reasons.push({ points, code, label, guidance }); }
    }
    score = Math.min(100, score);
    const band = score >= 60 ? 'high' : score >= 30 ? 'medium' : 'low';
    const recommendedAction =
      signals.documentExpired || signals.duplicateDocument ? 'reject_or_redo'
      : score >= 60 ? 'manual_review'
      : score >= 30 ? 'manual_review'
      : signals.addressMissing ? 'partially_verified'
      : 'verified';
    return { score, band, reasons, recommendedAction };
  }
  function explainRisk(signals = {}) {
    const r = scoreRisk(signals);
    const plain = r.reasons.length === 0
      ? 'No risk signals were flagged. That is a triage result only — it is not proof of identity and not a sanctions/AML check.'
      : `Risk score ${r.score}/100 (${r.band} band) from ${r.reasons.length} signal(s): ` +
        r.reasons.map(x => `${x.label} (+${x.points})`).join('; ') +
        `. Recommended action: ${r.recommendedAction}.`;
    return { ...r, explanation: plain, disclaimer: 'Deterministic triage signal only. Document-authenticity, liveness and sanctions checks require a provider (Veriff/Sumsub/Onfido); this is not compliance advice.' };
  }

  // --- Applicant validation (same rules as the product) ---------------------
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function validateApplicant(input = {}) {
    const errors = {};
    const fullName = String(input.fullName || '').trim();
    const email = String(input.email || '').trim().toLowerCase();
    const country = String(input.country || '').trim().toUpperCase();
    const documentType = String(input.documentType || '').trim();
    if (fullName.length < 2 || fullName.length > 120) errors.fullName = 'Enter the legal name (2-120 characters).';
    if (!EMAIL_RE.test(email)) errors.email = 'Enter a valid email address.';
    if (!/^[A-Z]{2}$/.test(country)) errors.country = 'Use a 2-letter country code (e.g. TW, US, GB).';
    if (!DOCUMENT_TYPES.includes(documentType)) errors.documentType = 'Choose a supported document type.';
    if (input.consent !== true) errors.consent = 'Consent is required before processing identity documents.';
    return { ok: Object.keys(errors).length === 0, errors, value: { fullName, email, country, documentType } };
  }

  // --- Planning helpers -------------------------------------------------------
  const DOC_REQUIREMENTS = {
    passport: { sides: ['front', 'selfie'], notes: ['Photo page only; machine-readable zone must be readable.', 'Check expiry date against your policy.'] },
    national_id: { sides: ['front', 'back', 'selfie'], notes: ['Both sides required; many national IDs put the expiry/serial on the back.'] },
    drivers_license: { sides: ['front', 'back', 'selfie'], notes: ['Both sides required.', 'Confirm the license class/expiry is acceptable under your policy.'] },
    residence_permit: { sides: ['front', 'back', 'selfie'], notes: ['Both sides required.', 'Check permit validity period, not just issue date.'] },
  };
  function documentPlan({ documentType = 'passport', requireAddressProof = false, country = '' } = {}) {
    const base = DOC_REQUIREMENTS[documentType];
    if (!base) return { ok: false, error: `Unsupported documentType "${documentType}". Supported: ${DOCUMENT_TYPES.join(', ')}.` };
    const sides = [...base.sides]; if (requireAddressProof) sides.push('address_proof');
    return {
      ok: true, documentType, country: String(country || '').toUpperCase() || null,
      requiredSides: sides,
      uploadRules: { maxFileMB: MAX_FILE_BYTES / 1024 / 1024, allowedMimeTypes: ALLOWED_MIME_TYPES, note: 'Validate magic bytes server-side; MIME type alone is attacker-controlled. Never accept documents through this MCP tool — use a secure upload flow.' },
      notes: [...base.notes, ...(requireAddressProof ? ['Proof of address: recent (typically < 3 months) utility bill or bank statement showing name and address.'] : []),
        'Capture explicit consent before processing.', 'Until a verification provider (Veriff/Sumsub/Onfido) is connected, plan for manual review of every session.'],
    };
  }
  function verificationPlan({ documentType = 'passport', requireAddressProof = false, hasProvider = false } = {}) {
    const doc = documentPlan({ documentType, requireAddressProof });
    if (!doc.ok) return doc;
    const steps = [
      { step: 1, name: 'Create session + capture consent', detail: 'Record consent timestamp and policy version before any document is processed.' },
      { step: 2, name: 'Collect documents', detail: `Require sides: ${doc.requiredSides.join(', ')} (${documentType}). Enforce type/size/magic-byte checks on upload.` },
      { step: 3, name: hasProvider ? 'Provider checks' : 'Manual review (no provider connected)', detail: hasProvider
        ? 'Run document-authenticity, liveness/face-match and sanctions screening through your provider (Veriff/Sumsub/Onfido).'
        : 'No provider connected: authenticity, liveness and sanctions checks cannot run, so every session routes to manual_review. Connect Veriff/Sumsub/Onfido before relying on automated decisions.' },
      { step: 4, name: 'Risk triage', detail: 'Score signals (name mismatch, expiry, duplicates, velocity…) and route by band: low → verified/partial, medium/high → manual review, expired/duplicate → reject-or-redo.' },
      { step: 5, name: 'Decision + audit trail', detail: 'Record decision, reviewer, reason codes and timestamps. Terminal states (verified/rejected/expired) must not move again.' },
      { step: 6, name: 'Retention + privacy', detail: 'Store documents privately (e.g. private object storage), restrict reviewer access, and delete per your retention policy and local law.' },
    ];
    return { ok: true, documentType, hasProvider: !!hasProvider, steps, disclaimer: 'Workflow planning only — not compliance advice. Requirements vary by jurisdiction and licence; confirm with your compliance counsel.' };
  }
  function reviewerChecklist({ signals = {}, status = 'manual_review' } = {}) {
    const risk = explainRisk(signals);
    const items = [
      { check: 'Consent recorded before processing', why: 'Processing identity documents without consent is a privacy-law problem.' },
      { check: 'Document in date and correct type/sides present', why: 'Expired or partial documents are the most common avoidable rejection.' },
      { check: 'Legal name on document matches account name (allow transliteration/order differences)', why: 'Name mismatch is a top fraud and false-reject signal.' },
      { check: 'Portrait/selfie plausibly the same person (provider liveness result if available)', why: 'Without a provider this is judgement only — escalate when unsure.' },
      { check: 'No duplicate document across accounts', why: 'Duplicates can mean fraud or innocent account recovery; check before deciding.' },
      { check: 'Attempt velocity looks human', why: 'Burst attempts suggest credential/document stuffing.' },
      { check: 'Decision, reason codes and reviewer identity written to audit trail', why: 'If it is not recorded, it did not happen — auditors will ask.' },
    ];
    return { status, risk, checklist: items, allowedDecisions: (TRANSITIONS[status] || []), note: isTerminal(status) ? `Status "${status}" is terminal; no further decision is allowed.` : 'Decide only into an allowed next status; never flip rejected → verified.' };
  }
  function sessionGuide(status) {
    const g = STATUS_GUIDE[status];
    if (!g) return { ok: false, error: `Unknown status "${status}". Known: ${SESSION_STATUSES.join(', ')}.` };
    return { ok: true, status, terminal: isTerminal(status), allowedNextStatuses: TRANSITIONS[status], ...g };
  }
  function auditSummary(events = []) {
    const list = Array.isArray(events) ? events : [];
    const byType = {}; const byDecision = {}; let first = null, last = null;
    for (const e of list) {
      const type = String(e?.type || e?.action || 'unknown'); byType[type] = (byType[type] || 0) + 1;
      if (e?.decision) byDecision[String(e.decision)] = (byDecision[String(e.decision)] || 0) + 1;
      const t = e?.timestamp || e?.at || e?.createdAt;
      if (t) { if (!first || t < first) first = t; if (!last || t > last) last = t; }
    }
    const gaps = [];
    if (!list.some(e => /consent/i.test(String(e?.type || e?.action || '')))) gaps.push('No consent event found — confirm consent was captured before processing.');
    if (!list.some(e => e?.decision || /decision|approve|reject|verified/i.test(String(e?.type || e?.action || '')))) gaps.push('No decision event found — every session should end with a recorded decision or expiry.');
    if (list.some(e => (e?.decision || /approve|reject/i.test(String(e?.type || ''))) && !e?.reviewer && !e?.actor)) gaps.push('A decision event has no reviewer/actor recorded.');
    return { eventCount: list.length, byType, byDecision, firstEventAt: first, lastEventAt: last, gaps, note: 'Summary of the events you supplied only; it cannot verify events that were never logged.' };
  }

  return { SESSION_STATUSES, DOCUMENT_TYPES, DOCUMENT_SIDES, MAX_FILE_BYTES, ALLOWED_MIME_TYPES, TRANSITIONS, canTransition, isTerminal, scoreRisk, explainRisk, validateApplicant, documentPlan, verificationPlan, reviewerChecklist, sessionGuide, auditSummary };
});
