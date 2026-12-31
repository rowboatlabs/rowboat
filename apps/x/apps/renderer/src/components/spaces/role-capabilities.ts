import type { spaces } from '@x/shared'

// 2026-12-28, role recommendations. Owners choose which workflows to add to
// the personality. Connector permissions remain independent of the role.
export const capabilities = {
    engineering: ['GitHub, terminal', 'Implement a fix', 'Reproduce the bug, add a failing regression test, then patch it and report the test result.'],
    'code-review': ['GitHub, CI', 'Review a pull request', 'Check the diff and CI results. Rank findings by impact and cite files and lines.'],
    devops: ['Monitoring, deployment logs', 'Triage an incident', 'Correlate alerts with recent deployments and propose a reversible mitigation.'],
    product: ['Linear, workspace search', 'Prioritize requests', 'Group requests by user problem, estimate reach and suggest acceptance criteria.'],
    research: ['Web search, workspace search', 'Compare sources', 'Compare independent sources, link the evidence and flag conflicting claims.'],
    data: ['SQL, spreadsheets', 'Audit a metric', 'Check the denominator, missing values and date range before comparing cohorts.'],
    growth: ['Analytics, spreadsheets', 'Plan an experiment', 'Identify a funnel drop and propose one experiment with a success metric and guardrail.'],
    sales: ['CRM, calendar', 'Prepare a call', 'Review the account history and draft discovery questions and a next step.'],
    support: ['Help desk, issue tracker', 'Triage a ticket', 'Collect reproduction steps, check for duplicate issues and draft a customer reply.'],
    'chief-of-staff': ['Calendar, mail', 'Prepare a briefing', 'Summarize upcoming decisions, outstanding commitments and blockers by owner.'],
} satisfies Record<spaces.AgentRoleId, [string, string, string]>
