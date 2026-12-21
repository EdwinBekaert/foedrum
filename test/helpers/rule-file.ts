import { WHY } from './rule-why.ts';

/** A rule file of the given scope, as the Brewery's and a repository's folders hold it. */
export const scopedRuleText = (id: string, scope: object, body: string): string =>
  `---\n${JSON.stringify({
    id,
    scope,
    kind: 'semantic',
    source: 'review of #7',
    ...WHY,
    created: '2026-10-01',
    status: 'active',
  })}\n---\n${body}\n`;

/** A rule file: JSON frontmatter, then the rule. */
export const ruleText = (id: string, body: string, status = 'active'): string =>
  `---\n${JSON.stringify({
    id,
    scope: {},
    kind: 'semantic',
    source: 'a review',
    ...WHY,
    created: '2026-01-01',
    status,
  })}\n---\n${body}\n`;
