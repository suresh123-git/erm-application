# Legal review checklist (CMP-06)

Every Indian obligation in the catalog, as loaded on 2026-12-22. Each row was checked against the source it links to. Obligations are written in plain words rather than copied, so check each one against the primary text, then tick it.

A reviewer signs off a framework by setting `review_status = 'legal_reviewed'`. Rows marked **verify** carry a detail that could not be confirmed from the primary text and need a specific answer.

## IN_CERTIN_2022

- **Code:** `IN_CERTIN_2022`
- **Status:** in_force
- **Source:** https://www.cert-in.org.in/PDF/CERT-In_Directions_70B_28.04.2022.pdf
- **Notes:** Directions No. 20(3)/2022-CERT-In of 28 Apr 2022, in force 60 days after issue (27 Jun 2022). Applies to service providers, intermediaries, data centres, body corporates and government organisations. CERT-In FAQs (May 2022) clarify scope.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | CERTIN-1 | **Report specified cyber incidents to CERT-In within 6 hours.** Report any incident type listed in Annexure I within 6 hours of noticing it or being told of it, by email, phone or fax to CERT-In. | Direction (ii); Annexure I |  |
| ☐ | CERTIN-2 | **Keep ICT logs for a rolling 180 days, stored in India.** Enable logging on all ICT systems, keep the logs secure and within Indian jurisdiction for a rolling 180 days, and hand them to CERT-In with an incident report or on its direction. | Direction (iv) |  |
| ☐ | CERTIN-3 | **Synchronise system clocks to NIC or NPL time.** Connect every ICT system clock to the NTP servers of NIC or NPL, or to servers traceable to them. Entities spanning several countries may use another accurate source that does not drift from NIC or NPL. | Direction (i) |  |
| ☐ | CERTIN-4 | **Name a Point of Contact and act on CERT-In orders.** Designate a Point of Contact, register it with CERT-In in the Annexure II format and keep it current; supply information or help CERT-In orders, within the time the order sets. | Direction (iii) |  |
| ☐ | CERTIN-5 | **Data centres, VPS, cloud and VPN providers keep validated subscriber records for 5 years.** Record validated names, hire period, allotted IPs, registration email/IP/time, purpose, validated address and contacts, and ownership pattern; keep them 5 years after the registration ends, or longer if another law says so. | Direction (v) |  |
| ☐ | CERTIN-6 | **Virtual asset service providers keep KYC and transaction records for 5 years.** Keep KYC information and enough transaction detail (parties, IPs with time and zone, transaction ID, keys or addresses, nature, date, amount) to reconstruct each transaction, for 5 years. | Direction (vi) |  |
| ☐ | CERTIN-ANNEX-I | **Reportable incident types (20 categories).** Annexure I lists 20 types, from targeted scanning and compromise of critical systems through ransomware, phishing, DDoS, data breach and leak, payment-system and cloud attacks, to attacks on AI and ML systems. Use it to classify incidents for the 6-hour clock. | Annexure I |  |

## IN_DPDP_2023

- **Code:** `IN_DPDP_2023`
- **Status:** upcoming
- **Source:** https://www.meity.gov.in/static/uploads/2025/11/53450e6e5dc0bfa85ebd78686cadad39.pdf
- **Notes:** Rules notified 13 Nov 2025 (Gazette). Rule 1: rules 1, 2 and 17-21 in force at once; rule 4 (consent managers) one year later (13 Nov 2026); rules 3, 5-16, 22 and 23 eighteen months later (13 May 2027). Penalties under the Act reach INR 250 crore for failed security safeguards.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | DPDP-R3 | **Give a stand-alone, plain-language notice before consent.** The notice must make sense on its own, itemise the personal data and each purpose, and explain how to withdraw consent (as easily as it was given), exercise rights and complain to the Board. | Rule 3; Act s.5 |  |
| ☐ | DPDP-R6 | **Reasonable security safeguards, at least the Rule 6 list.** At minimum: encryption, masking or tokenisation; access control; logging and monitoring to detect and investigate misuse; backups and continuity; one-year retention of logs and personal data unless another law says otherwise; security terms in processor contracts; and organisational measures to make these stick. | Rule 6; Act s.8(5) |  |
| ☐ | DPDP-R7 | **Notify personal data breaches: principals and the Board without delay, full report within 72 hours.** Tell each affected person without delay, in plain words through their account or registered contact, what happened, likely effects, what you did and what they can do. Tell the Board without delay, then within 72 hours (or longer if the Board allows) give the facts, mitigation, who caused it if known, remedies and the notices sent. | Rule 7; Act s.8(6) |  |
| ☐ | DPDP-LOG | **Keep personal data, traffic data and processing logs for at least one year.** Rule 8(3) requires the fiduciary and its processors to keep the personal data, related traffic data and processing logs for at least one year after processing, for the Seventh Schedule purposes, then erase them unless a law requires longer. | Rule 8(3); Seventh Schedule |  |
| ☐ | DPDP-R8 | **Erase data once its purpose is served; warn 48 hours before erasure.** Large e-commerce, social media and online gaming platforms in the Third Schedule must erase data three years after the person last engaged, and every fiduciary erases once the purpose is no longer served unless a law requires retention. Tell the person at least 48 hours before erasure. | Rule 8(1)-(2); Third Schedule; Act s.8(7) | Online gaming row of the Third Schedule was cut off in the captured text; confirm its period. |
| ☐ | DPDP-R9 | **Publish a contact for data protection questions.** Show the business contact of the Data Protection Officer (or another person who can answer) prominently on the website or app, and include it in every reply to a rights request. | Rule 9; Act s.8(9) |  |
| ☐ | DPDP-R10 | **Verifiable parental consent for children; guardian checks for persons with disability.** Before processing a child's data, verify that the consenting parent is an identifiable adult using reliable details or a token from an authorised provider such as DigiLocker. For a person with a disability, verify the lawful guardian's appointment. | Rules 10-11; Act s.9 |  |
| ☐ | DPDP-SDF | **Significant data fiduciaries: yearly DPIA and audit, algorithm checks, data localisation.** Every 12 months run a Data Protection Impact Assessment and an audit and send significant findings to the Board; check that algorithmic software does not put rights at risk; keep data that the government specifies inside India. | Rule 13; Act s.10 |  |
| ☐ | DPDP-R14 | **Publish how to exercise rights; resolve grievances within 90 days.** Explain how people make access, correction and erasure requests and what details they need; answer grievances within a reasonable time of no more than 90 days; let people nominate someone to act for them. | Rule 14; Act ss.11-14 |  |
| ☐ | DPDP-R15 | **Cross-border transfers follow any government conditions.** Transfers outside India are allowed, subject to requirements the central government sets by order about making data available to foreign states. | Rule 15; Act s.16 |  |

## RBI (Commercial Banks – Cybersecurity, Technology: Risk, Resilience and Assurance Framework) Directions, 2026

- **Code:** `IN_RBI_CYBER_2026`
- **Status:** in_force
- **Source:** https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=13643
- **Notes:** In force on issue (31 Jul 2026), no transition. Repeals the 2023 IT Governance Master Direction and the 2016 Cyber Security Framework for commercial banks. Text follows the Commercial Banks version; RBI issued parallel directions for small finance banks, payments banks, UCBs, NBFCs, credit information companies and AIFIs with entity-specific differences.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | CTRRA-II-A | **Board approves IT, information security, cybersecurity and BCP policies and reviews them yearly.** The Board approves the IT, information security, cybersecurity and business continuity policies and reviews them at least once a year. | Ch II-A, paras 7-8 |  |
| ☐ | CTRRA-III-B | **Separate Board-approved cybersecurity policy.** Keep a cybersecurity policy distinct from the broader IT and information security policy, approved by the Board. | Ch III-B, paras 14-15 |  |
| ☐ | CTRRA-III-C | **IT Strategy Committee: 3+ directors, expert independent chair, quarterly.** A Board-level IT Strategy Committee of at least three directors, chaired by an independent director with at least 7 years of IT expertise, meets at least quarterly and reviews BCP/DR at least yearly. | Ch III-C, paras 16-19 |  |
| ☐ | CTRRA-III-D | **IT Steering Committee meets at least quarterly.** Senior management runs the Board-approved IT strategy through an IT Steering Committee that meets at least every quarter. | Ch III-D, paras 21-22 |  |
| ☐ | CTRRA-III-G | **CISO reports to the risk function; quarterly cyber risk review.** Appoint a CISO (preferably General Manager rank) reporting to the risk executive, who reviews cyber risk with the Board, its risk committee or the ITSC at least quarterly. | Ch III-G, paras 27-28 |  |
| ☐ | CTRRA-III-J | **No end-of-support technology; refresh plan.** Avoid hardware and software past end of support and keep a refresh plan to replace them in time. | Ch III-J, paras 34-38 |  |
| ☐ | CTRRA-IV | **Yearly IT and information security risk review and rating.** The Board risk committee, with the ITSC, updates the IT risk policy at least yearly; security infrastructure and policies are reviewed yearly and risks rated low to very high. | Ch IV-A to IV-C, paras 39-46 |  |
| ☐ | CTRRA-V-A | **Asset inventory, data classification and data dictionary.** Keep an up-to-date inventory of IT assets, classify data, and maintain an enterprise data dictionary. | Ch V-A, paras 47-50 |  |
| ☐ | CTRRA-V-B | **Data leak prevention, including remote wipe of mobile devices.** Run a comprehensive data leak prevention programme, including the ability to wipe lost mobile devices. | Ch V-B, paras 51-54 |  |
| ☐ | CTRRA-V-D | **Software inventory and emergency patching of actively exploited flaws.** Keep a central software inventory, control installation, and patch critical vulnerabilities that are being actively exploited as an emergency. | Ch V-D, paras 56-59 |  |
| ☐ | CTRRA-V-I | **Secure development: threat modelling, secure coding, testing; source code or escrow.** Threat-model and test applications before and after go-live, code securely, and hold vendor source code or an escrow, with vendor security certificates renewed on material changes. | Ch V-I, paras 79-92 |  |
| ☐ | CTRRA-V-J | **Audit logs on critical systems, monitored regularly.** Log activity on critical systems and review the logs regularly. (No retention period is set here; CERT-In's 180 days applies.) | Ch V-J, paras 93-97 |  |
| ☐ | CTRRA-V-L | **Least privilege and MFA for privileged access to critical systems.** Grant access on need; MFA is mandatory for privileged users of critical systems; no local admin rights on workstations; deactivate dormant accounts. | Ch V-L, paras 104-113 |  |
| ☐ | CTRRA-V-O | **Email anti-spoofing with DMARC.** Protect the bank's email domains against spoofing, including DMARC. | Ch V-O, paras 117-120 |  |
| ☐ | CTRRA-V-Q | **Third-party risk: assessment, audit rights, RBI access.** Assess vendor risk, keep the right to audit and RBI access, and require vendors to report incidents to the bank promptly. | Ch V-Q, paras 126-139 |  |
| ☐ | CTRRA-V-W | **Vulnerability assessment every 6 months, penetration test every 12 months.** For critical and customer-facing DMZ systems, run VA at least half-yearly and PT at least yearly; report remediation status to the ITSC and Information Security Committee at least quarterly. | Ch V-W, paras 149-161 |  |
| ☐ | CTRRA-V-Y | **DR drills every 6 months, a full working day on DR, near-zero RPO.** Drill disaster recovery for critical systems at least half-yearly, run from DR for at least a full working day, keep DC and DR identical, and meet an ITSC-approved minimal RTO with near-zero RPO for critical systems. | Ch V-Y, paras 163-174 |  |
| ☐ | CTRRA-V-Z | **Report cyber incidents on DAKSH within 6 hours; Cyber Crisis Management Plan.** Report cyber incidents to RBI on the DAKSH platform within 6 hours of detection, inform CERT-In, and keep a documented Cyber Crisis Management Plan. | Ch V-Z, paras 175-193 |  |
| ☐ | CTRRA-V-BB | **Security awareness for staff, managers and the Board.** Train new joiners, and train lower and middle management and the Board and senior management every year; check that awareness works. | Ch V-BB, paras 198-204 |  |
| ☐ | CTRRA-VI | **24x7 Cyber Security Operations Centre.** Run a CSOC with SIEM, threat intelligence and round-the-clock monitoring, briefing the Board and ITSC on threats. | Ch VI, paras 212-223 |  |
| ☐ | CTRRA-VII | **IS audit policy approved by the Audit Committee and reviewed yearly.** The Audit Committee approves the information systems audit policy, reviews it at least yearly, and audits are planned on risk. | Ch VII, paras 224-229 |  |

## IN_RBI_IT_GOV_2023 (superseded)

Repealed for commercial banks on 31 Jul 2026 by the Cybersecurity, Technology: Risk, Resilience and Assurance Framework Directions, 2026. Kept so existing control mappings and history stay readable; map controls to IN_RBI_CYBER_2026.

## RBI (Commercial Banks – Managing Risks in Outsourcing) Directions, 2025

- **Code:** `IN_RBI_OUTSOURCING_2025`
- **Status:** in_force
- **Source:** https://www.rbi.org.in/scripts/NotificationUser.aspx?Id=13139
- **Notes:** In force on issue. Existing IT outsourcing agreements comply at renewal or by 10 Apr 2026, whichever is earlier; new ones from signature. Replaces the 2023 IT outsourcing Master Direction and earlier financial-services outsourcing guidance for commercial banks; parallel directions exist per entity type.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | OUT25-II | **Board-approved outsourcing policy; half-yearly Board review of material outsourcing.** The Board approves the outsourcing policy, reviews material outsourcing records every six months, and the bank files an annual compliance certificate with the Department of Supervision. | Ch II, paras 9-13; para 36 |  |
| ☐ | OUT25-III-15 | **Core functions are never outsourced.** Internal audit, compliance, KYC decisions on deposit accounts, loan sanction and investment portfolio management stay in house. | Ch III, para 15 |  |
| ☐ | OUT25-DD | **Risk-based due diligence and at least yearly review of financial service providers.** Assess providers before signing and renewing; review the condition of financial service providers at least yearly, and IT providers at a risk-based frequency. | paras 29-38, 66-75 |  |
| ☐ | OUT25-CONTRACT | **Contracts with audit and RBI inspection rights, sub-contracting only with approval.** The written agreement gives the bank audit rights and RBI inspection rights, requires the bank's prior approval for sub-contracting, and keeps data in India where applicable. | paras 34, 47, 69 |  |
| ☐ | OUT25-INCIDENT | **Report provider cyber incidents to RBI within 6 hours; breaches immediately.** Report a service provider's cyber incident to RBI within six hours of the provider detecting it, and notify security breaches to RBI immediately. | paras 28, 56, 64(3) |  |
| ☐ | OUT25-EXIT | **Exit strategy with continuity and safe data removal.** Plan for exit so service continues during and after it, and make the provider return or securely destroy data without altering it in transition. | paras 79-82 |  |
| ☐ | OUT25-CLOUD | **Cloud: exit strategy, data lifecycle, bank-controlled encryption keys.** For cloud services, cover exit, the data lifecycle and keep control of encryption keys with the bank. | para 92 |  |
| ☐ | OUT25-GRIEV | **Customers can complain about outsourced services; answers within 30 days.** The bank stays responsible for complaints about outsourced work and publishes a response time of at most 30 days. | paras 49-52, 93-94 |  |

## IN_RBI_IT_OUTSOURCING_2023 (superseded)

Replaced for commercial banks on 28 Nov 2025 by the Managing Risks in Outsourcing Directions, 2025. Kept for existing mappings and history.

## IN_SEBI_CSCRF_2024

- **Code:** `IN_SEBI_CSCRF_2024`
- **Status:** in_force
- **Source:** https://www.sebi.gov.in/legal/circulars/aug-2024/cybersecurity-and-cyber-resilience-framework-cscrf-for-sebi-regulated-entities-res-_85964.html
- **Notes:** Circular SEBI/HO/ITD-1/ITD_CSC_EXT/P/CIR/2024/113 of 20 Aug 2024, with clarifications of 31 Dec 2024, 28 Mar 2025 and 30 Apr 2025, and the 24 Aug 2026 circular aligning incident reporting with the FIRE format. Compliance from 1 Jan 2025 or 1 Apr 2025 depending on entity type. Obligations scale with the entity category.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | CSCRF-1 | **Apply the standards for your CSCRF category.** Classify the entity as a Market Infrastructure Institution, Qualified, Mid-size, Small-size or Self-certification RE; the applicable standards and frequencies follow the category. | Part I §2 |  |
| ☐ | CSCRF-GV | **Governance: context, roles, policy, oversight, risk and supply chain.** Set cyber governance covering organisational context, roles, policy, oversight, risk management strategy and supply-chain risk (GV.OC, GV.RR, GV.PO, GV.OV, GV.RM, GV.SC). | Part I §1 |  |
| ☐ | CSCRF-ITC | **IT Committee meets quarterly (MIIs, Qualified and Mid-size REs).** MIIs, Qualified and Mid-size REs keep an IT Committee that meets every quarter; Small-size and Self-certification REs need not. | Table 15 |  |
| ☐ | CSCRF-ISO | **ISO 27001 certification for MIIs and Qualified REs.** MIIs and Qualified REs obtain ISO/IEC 27001 certification within a year of the framework. | §4.2.1; PR.IP.S16 |  |
| ☐ | CSCRF-VAPT | **VAPT at least yearly (twice yearly for protected systems); close findings within 3 months.** Test at least once a year (twice, once per half-year, for protected systems and CII), report within a month, close findings within 3 months and revalidate within 5 months. | §4.3.2; Tables 18-19 |  |
| ☐ | CSCRF-AUDIT | **Cyber audit twice yearly for MIIs and Qualified REs, otherwise yearly.** MIIs and Qualified REs are audited at least twice a year, others at least yearly; audits cover all critical systems and a 25% sample of the rest; follow-on audit within 5 months. | §4.4.1; Tables 21-22 | Frequency for Mid-size and Small-size REs offering IBT or algo trading was not visible in the captured text. |
| ☐ | CSCRF-CCI | **Cyber Capability Index: MIIs half-yearly (third party), Qualified REs yearly (self).** Score cyber capability on the 23-parameter index: MIIs by a third party every six months, Qualified REs by self-assessment yearly; submit evidence within 15 days. | Box Item 4; Table 15 |  |
| ☐ | CSCRF-SOC | **Continuous monitoring through a SOC (own, third-party or Market SOC).** Every RE is monitored by its own or group SOC, a third-party SOC or the Market SOC; Small-size and Self-certification REs join the Market SOC; SOC efficacy is assessed half-yearly for MIIs and Qualified REs. | §4.5 |  |
| ☐ | CSCRF-RS | **Report cyber incidents to SEBI within 6 hours, details on the portal within 24 hours.** Email SEBI within 6 hours of detecting an incident and file details on SEBI's incident reporting portal within 24 hours (FIRE format since the 24 Aug 2026 circular); report to CERT-In under its directions; keep an incident response plan, a Cyber Crisis Management Plan and do root-cause analysis. | Part I §5 (RS); circular of 24 Aug 2026 |  |
| ☐ | CSCRF-DATA | **Keep regulatory data in India.** Store regulatory data within India; if a hosted service runs outside India, keep a readable copy in India. | Definitions §16(e), §8 |  |

## IRDAI Information and Cyber Security Guidelines, 2026

- **Code:** `IN_IRDAI_ICS_2026`
- **Status:** in_force
- **Source:** https://irdai.gov.in/
- **Notes:** Issued 6 Apr 2026, to be complied with from the current financial year (FY 2026-27). Replaces the 2023 guidelines. Applies to insurers (including foreign reinsurance branches), intermediaries (brokers, corporate agents, web aggregators, TPAs, IMFs, repositories, ISNP, corporate surveyors, MISPs, CSCs) and the Insurance Information Bureau. The detailed annexure was not readable from here: items marked for verification carry forward from IRDAI circulars of 13 Jun 2023 and 24 Mar 2025.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | ICS26-GOV | **Board and ISRMC oversight of information and cyber security.** Board-level oversight with an Information Security Risk Management Committee and a CISO; the guidelines set minimum standards and governance mechanisms for every regulated entity. | Circular of 6 Apr 2026, para 5; guidelines (Annexure B) | Confirm ISRMC meeting frequency and CISO independence wording in Annexure B. |
| ☐ | ICS26-INC | **Report cyber incidents to IRDAI and CERT-In within 6 hours.** Report cyber incidents to IRDAI in the prescribed format within 6 hours of noticing them, and to CERT-In under its directions; follow up with details and forensic findings. | IRDAI circulars of 13 Jun 2023 and 24 Mar 2025 (Cyber Incident or Crisis Preparedness) | Confirm the 2026 guidelines keep the 6-hour window and the 24-hour detailed follow-up. |
| ☐ | ICS26-LOG | **Keep ICT and application logs for a rolling 180 days in India.** Monitor and keep all ICT infrastructure and application logs for a rolling 180 days within Indian jurisdiction, and synchronise clocks to authorised NTP sources. | IRDAI circular of 24 Mar 2025; CERT-In directions (i), (iv) | Confirm whether the 2026 guidelines lengthen retention. |
| ☐ | ICS26-AUDIT | **Yearly cyber security audit filed with IRDAI.** Have a yearly information and cyber security audit and file the report, with the Board's comments, with IRDAI within the deadline set in the guidelines. | 2023 guidelines (90 days after year end); 2026 guidelines | The 2026 guidelines reportedly shorten the audit-to-filing window; confirm the new deadline. |
| ☐ | ICS26-DATA | **Keep specified data within India.** Store the data the guidelines specify within India, including when using cloud services. | 2023 and 2026 guidelines | Confirm the 2026 scope of localisation. |

## IN_IRDAI_ICS_2023 (superseded)

Replaced on 6 Apr 2026 by the IRDAI Information and Cyber Security Guidelines, 2026. Kept for existing mappings and history.

## IN_SEBI_LODR_REG21

- **Code:** `IN_SEBI_LODR_REG21`
- **Status:** in_force
- **Source:** https://www.sebi.gov.in/legal/regulations/
- **Notes:** Regulation 21 applies to the top 1000 listed entities by market capitalisation and, from the 2024 amendments, high-value debt listed entities. The May 2024 amendment widened the gap between RMC meetings from 180 to 210 days; the Dec 2024 amendment ties meeting counts to the financial year.

| ✓ | Ref | Obligation (our wording) | Clause | Verify |
|---|---|---|---|---|
| ☐ | REG21-3 | **Committee meets at least twice each financial year, no more than 210 days apart.** Hold at least two RMC meetings in each financial year with no more than 210 days between consecutive meetings (180 days before the May 2024 amendment). | Reg. 21(3A), (3B) as amended 2024 | Confirm the in-force date of the 210-day change for your entity type. |

## Regulator clocks to confirm

| Clock | Hours | Basis |
|---|---|---|
| CERT-In | 6 | Direction (ii), 28 Apr 2022 |
| RBI (DAKSH) | 6 | 2026 Directions, Ch V-Z |
| RBI (provider incident) | 6 | Outsourcing Directions 2025, para 56 |
| SEBI | 6 by email, then 24 on the portal | CSCRF RS; 24 Aug 2026 circular |
| IRDAI | 6 | IRDAI circulars of 2023 and 2025; confirm in the 2026 guidelines |
| DPDP Board | 72 for the detailed report, from 13 May 2027 | Rule 7 |
| GDPR | 72 where feasible | Art. 33 |
