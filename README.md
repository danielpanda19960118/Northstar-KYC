# Northstar KYC MCP — free KYC workflow helpers for AI assistants

<!-- mcp-name: io.github.danielpanda19960118/northstar-kyc-mcp -->

A free, MIT-licensed [Model Context Protocol](https://modelcontextprotocol.io)
server that gives Claude, ChatGPT, Cursor and other MCP clients read-only
KYC (know-your-customer) workflow helpers: risk-reason explanations,
reviewer checklists, document-requirement and verification-step planning,
a session-status guide, and audit-trail summaries. Zero dependencies,
runs locally over stdio, no data leaves your machine.

**Honest limits — read this first:**

- This server performs **no real identity verification**. It never sees,
  accepts, or checks identity documents; inputs are structured/text only.
  **Never send real identity documents or document images to these tools.**
- Document-authenticity, liveness/face-match and sanctions/AML checks
  require a specialist provider (e.g. Veriff, Sumsub, Onfido). Until one
  is connected, verification sessions route to **manual review**.
- Risk scores here are a deterministic triage signal with explainable
  reason codes — not proof of identity and not a sanctions check.
- Nothing here is **compliance advice**. KYC requirements vary by
  jurisdiction and licence; confirm your flow with compliance counsel.

> Need the hosted product — applicant flow with consent, reviewer console
> (risk reasons, approve/redo/reject, audit trail, CSV export),
> multi-tenant API with hashed scoped keys, and private document storage?
> That's the **Northstar KYC rental**:
> **https://northstar-kyc-demo.pages.dev** — $499/mo, with a 14-day
> paid pilot fully credited toward month one.

## Tools

| Tool | What it does |
|---|---|
| `explain_risk_reasons` | Score risk signals (name mismatch, expired doc, selfie mismatch, duplicates, velocity…) 0–100 with reason codes, plain-English explanation, guidance and recommended action |
| `reviewer_decision_checklist` | Manual-review checklist + risk score + which decision statuses are allowed from the current status |
| `document_requirement_planner` | Required sides (front/back/selfie/address proof) per document type, upload rules (25 MB, PDF/PNG/JPEG/WebP, magic-byte checks) |
| `verification_step_planner` | End-to-end flow plan: consent → collection → provider checks or manual review → triage → decision/audit → retention |
| `session_status_guide` | What each session status means, allowed next statuses, reviewer next steps, applicant-facing message |
| `audit_summary` | Counts by type/decision, time span, and gaps (missing consent/decision/reviewer) in audit events you supply |

## Install

```bash
npx -y northstar-kyc-mcp-server
```

Claude Code:

```bash
claude mcp add --transport stdio northstar-kyc -- npx -y northstar-kyc-mcp-server
```

Generic MCP client config:

```json
{
  "mcpServers": {
    "northstar-kyc": {
      "command": "npx",
      "args": ["-y", "northstar-kyc-mcp-server"]
    }
  }
}
```

Requires Node.js >= 18. No API keys, no environment variables.

## Example prompts

- "A KYC session flagged name mismatch and low image quality — explain the risk and what the reviewer should do."
- "Plan document requirements for a national ID with proof of address, and the full verification flow if we have no provider connected yet."
- "What does the `redo_required` status mean, and what should we tell the applicant?"

## Development

```bash
npm test
```

## License

MIT. The hosted Northstar KYC product is a separate commercial rental;
this free server is a genuinely useful subset, not a trial that phones home.
