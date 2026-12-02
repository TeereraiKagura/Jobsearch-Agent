# Candidate Brief — Job Search Agent Context

> Copy to `data/candidate-brief.md` and fill in. The agent treats this file as the single source of truth about the candidate: it is sent to Claude with every scoring call.

## 1. Candidate snapshot
| Field | Value |
|---|---|
| Credentials | e.g. MD (year) · MPH · MSc |
| Current role | Title, employer, dates. Say plainly what the role is and is not. |
| Work authorization | e.g. does not require visa sponsorship |
| Usable US addresses | e.g. Princeton NJ · Brooklyn NY |
| Location stance | e.g. remote, hybrid and relocation all acceptable |
| Ambition stance | e.g. tier stretch roles instead of filtering them out |

### Verified experience timeline (use these dates only)
- **Employer** — Title · Mon YYYY–present — one line with real numbers

### Known gaps (be honest; never claim these)
- e.g. no hands-on EHR / FHIR experience
- e.g. no US medical licence

### Genuine strengths to match against
e.g. psychiatry & neurology · clinical evaluation of AI tools · startup diligence

## 2. Search tracks

Rule-based scoring reads these bullet lists as target titles: separate titles with `·`, put alternatives in parentheses or between ` / `, and quote extra examples ("New Ventures"). A posting whose title contains every word of a target title (ignoring "Senior") scores full track fit.

### Track A — Clinical AI / Health Tech *(highest priority)*
- Healthcare AI Specialist · Clinical AI Specialist · Clinical Specialist (AI / Mental Health / Health Optimization)
- Clinical Prompt Engineer · AI Trainer (physician / medical) · Medical AI Clinical Reviewer / Evaluator
- Clinical AI Evaluation (lead, specialist, scientist) · Clinical AI Safety / Validation / Quality
- Medical AI Scientist · Clinical Scientist (AI) · Clinical AI Researcher
- Clinical Product Manager · Clinical Product Lead · Clinical Product Specialist · Member of Clinical Staff
- Clinical AI Strategy · AI Strategy (healthcare / medical affairs) · Head of AI Clinical Excellence · Medical Director (AI / digital)
- Digital therapeutics / digital mental health clinical roles

### Track B — Healthcare Venture Capital, Innovation & Investing
- Healthcare / Life Sciences VC Associate · Senior Associate · Investment Analyst · Principal (stretch)
- Corporate venture (health systems, payers, pharma, medtech): e.g. "Ventures Associate", "New Ventures"
- Venture Fellow · Venture Scout · Fellowship programs (often off-LinkedIn)
- Venture studios: Entrepreneur in Residence (EIR), Origination, Venture Architect, Operating Principal, Chief of Staff (venture)
- Clinical / scientific diligence · Portfolio strategy / portfolio growth · Search & Evaluation (BD) · Impact / philanthropic venture funds

### Track C — Technology Commercialization
- Technology Transfer / Technology Licensing (associate, manager, assistant director)
- Technology Commercialization Specialist / Manager · New Ventures Manager
- Corporate Partnerships (university tech ventures) · Venture Development · Translational / accelerator programs (e.g. SPARK)
- Business Development & Licensing in health/medical contexts

### Track D — Neuroscience Medical / Commercial *(CNS MSL is high priority; the rest is lower priority)*
- MSL (CNS, psychiatry, neurology) · Medical Director / Global Medical (psychiatry, neuroscience) · Medical Affairs strategy
- Commercial / sales-adjacent neuroscience roles (e.g. Therapeutic Specialist)
- Thought Leader Liaison · Thought Leader Manager


### Track E — Health Tech / Tech Sales *(added Nov 19, 2026)*
- Healthcare Account Executive · Digital Health Account Executive · Health Tech Sales Executive · Enterprise Account Executive (healthcare / health systems / payer / life sciences)
- Clinical Sales Specialist (AI / digital health) · Clinical Solutions Consultant · Strategic Account Manager (health systems / payer)
- Life Sciences Account Executive · Pharma Account Executive (SaaS / data / AI)
- Tech sales: Account Executive (SaaS / AI) · Sales Development Representative · Business Development Representative · Solutions Consultant · Customer Success Manager (healthcare)
_Device field sales and OR case support stay excluded (see Default exclusions)._

### Track F — Life Sciences Consulting *(added Nov 24, 2026)*
- Commercial Strategy Consultant · Life Sciences Consultant · Life Sciences Strategy Consultant · Pharma Strategy Consultant · Launch Strategy Consultant

## 3. Default exclusions
- e.g. pure software / ML engineering roles requiring production code

## 5. Already applied (for de-duplication)
- Companies with applications already submitted (rule-based scoring treats these as top employers): Example Neuro Therapeutics, Example Health AI, plus ~10 others.

## 6. How results should be presented
- Ranked best-first, grouped by track, ★ on top picks; title · company · location · age · link, why it fits, main gap.
