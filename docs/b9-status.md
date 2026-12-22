# B9 AI assistance, regulatory change, emerging risk and AI governance: status against the backend blueprint

Task IDs match the tracker in the [ERM backend blueprint](https://claude.ai/artifact/Kj1EJn1m2ZE49QieYEGvCR).
Updated 22 Dec 2026. Migration `0022_b9_ai.sql`.

## AI assistance (AIA)

| Task | Status | What exists |
|---|---|---|
| AIA-01 AI gateway: model routing, PII redaction, prompt and response logs | Done | Bedrock (India only) or a local stub; fast and standard models; redaction and restore; budget; every call logged (ADR-066) |
| AIA-02 Suggestions: classification, control mapping, duplicate risks | Done | Candidates from tenant data, answers checked against them (ADR-067) |
| AIA-03 Evidence extraction with citations | Done | PDF, Word and text; every value quoted and located; accepted facts tied to the document version and hash |
| AIA-04 Draft narrative reports for human approval | Done | Risk profile, issue status and engagement summaries from computed facts; numbers checked; edits kept |
| AIA-05 Suggestion decision API and per-tenant AI-off switch | Done | Accept or reject, with selection and edits; off by default per tenant; per-task switches; expiry |
| AIA-06 Evaluation harness and drift monitoring | Done | Synthetic cases per task, thresholds, acceptance drift, rejection rate and latency alerts (ADR-068) |

## Regulatory change monitoring (RCM)

| Task | Status | What exists |
|---|---|---|
| RCM-01 Feed intake: SEBI, RBI, IRDAI, MeitY, CERT-In | Done | RBI and SEBI RSS; IRDAI listing reader (starts disabled); CERT-In and MeitY manual intake; hourly polling (ADR-069) |
| RCM-02 AI summaries and impact suggestions on requirements | Done | Quoted obligations, effective date, suggested impacted requirements |
| RCM-03 Change review workflow and control updates | Done | Assigned reviewer, impacts, decision, issues for control owners, closes when they're done |

## Emerging risk (EMR)

| Task | Status | What exists |
|---|---|---|
| EMR-01 Emerging risk register and horizon scanning | Done | Horizon, velocity, impact, review reminders, promotion into the register, dismissal with a reason (ADR-070) |
| EMR-02 External signal feeds with trend tagging | Done | Signal intake, AI or manual tagging to the taxonomy and emerging risks, monthly trend |

## AI and model governance (AIG)

| Task | Status | What exists |
|---|---|---|
| AIG-01 AI system and model inventory | Done | Computed tier with override, links to vendors and risks, the platform's own assistant registered automatically |
| AIG-02 AI risk assessments mapped to NIST AI RMF and ISO/IEC 42001 | Done | 19 NIST categories mapped to ISO 42001 Annex A objectives, scoring, approval by someone else, yearly reassessment for high tier |

## To turn AI on in production
1. In the Bedrock console for ap-south-1, enable model access and note the India profile ids (`in.anthropic...`) for a standard and a fast model.
2. Set the Terraform variables `ai_enabled = true`, `ai_model_standard` and `ai_model_fast`, then apply. IAM allows Bedrock only in ap-south-1 and ap-south-2.
3. A tenant administrator turns AI on with `PUT /v1/ai/settings`, then runs `POST /v1/ai/evaluations` once to check the model before people rely on it.

## Permissions and roles
AI (CONFIGURE, LOGS), REG_CHANGE (CHANGE, REVIEW, DISPLAY), EMERGING_RISK (CHANGE, DISPLAY), AI_SYSTEM (CHANGE, ASSESS, APPROVE, DISPLAY). Compliance officers handle regulatory change. Risk managers handle emerging risks and assess AI systems. The CRO approves AI assessments. Auditors read everything, including the AI call logs.

## Tests
`src/ai/ai.spec.ts`, `test/b9-ai.e2e.test.ts`.
