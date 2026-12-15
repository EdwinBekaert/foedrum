// Where the sanitizer brewer comes from and how the wiring runs it (ADR 1729): serve's setup finds it
// among the Brewery's brewers and Foedrum's defaults though no recipe names it, and the driver wiring
// runs it on the shell's brewer runner when the shell gives no sanitizer of its own. Fakes stand for
// GitHub and for claude; no process starts.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { type Opened, sanitizerOf, wireDriver } from '../../src/cli/driver-wiring.ts';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { createCommandLog } from '../../src/engine/command-log.ts';
import type { DriverNotice } from '../../src/engine/driver.ts';
import { messageOf } from '../../src/platform/errors.ts';
import { fakeGitHubApi } from '../helpers/fake-github-api.ts';
import { claudeModels } from '../helpers/models.ts';
import { INJECTION } from '../helpers/order-cleaning.ts';
import { commentPart, issuePart } from '../helpers/order-secrets.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';
import { serveFixture, t0 } from '../helpers/serve-fixture.ts';

const defaultFile = readFileSync(
  join(import.meta.dirname, '..', '..', 'defaults', 'brewers', 'sanitizer.md'),
  'utf8',
);
const withFiles = (
  brewers: { path: string; text: string }[],
  own: { path: string; text: string }[] = [],
) => {
  const inputs = serveInputs();
  const result = serveSetup({
    ...inputs,
    files: {
      ...inputs.files,
      brewery: {
        ...inputs.files.brewery,
        brewers: [...inputs.files.brewery.brewers, ...own],
        defaults: { brewers },
      },
    },
  });
  assert.ok(result.kind === 'ready', result.kind === 'refused' ? result.problems.join('; ') : '');
  return result.setup;
};
const bodyOf = (text: string): string => text.slice(text.indexOf('\n---\n', 4) + 5);

describe('serve setup: the sanitizer brewer', () => {
  it("is Foedrum's default file, though no recipe names it", () => {
    const { sanitizer } = withFiles([{ path: 'defaults/brewers/sanitizer.md', text: defaultFile }]);
    assert.equal(sanitizer?.brewer.name, 'sanitizer');
    assert.equal(sanitizer?.instructions, bodyOf(defaultFile));
  });

  it("is the Brewery's own file when it has one of the name", () => {
    const own = defaultFile.replace('"description": "Reads', '"description": "The Brewery reads');
    const { sanitizer } = withFiles(
      [{ path: 'defaults/brewers/sanitizer.md', text: defaultFile }],
      [{ path: 'brewers/sanitizer.md', text: own }],
    );
    assert.match(sanitizer?.brewer.description ?? '', /^The Brewery reads/);
  });

  it('is none when the Brewery has no such file and no default', () => {
    assert.ok(!('sanitizer' in withFiles([])));
  });
});

describe('wireDriver: the sanitizer of a claimed issue', () => {
  const f = serveFixture();

  /** Orders acme/web#21, whose comment needs a look, and ticks a driver wired over a shell with no sanitizer of its own. */
  const ticked = async (setup = f.setup) => {
    const api = fakeGitHubApi({
      login: 'ann',
      issues: {
        'acme/brewery': [{ number: 12, labels: [], author: 'ann', title: 'T', body: 'B' }],
        'acme/web': [
          {
            number: 21,
            labels: [],
            author: 'alice',
            title: 'Dark theme',
            body: `Please add one.\n${INJECTION}`,
          },
        ],
      },
    });
    const log = createCommandLog({ store: f.store, recipes: setup.recipes });
    log.issue({ kind: 'order', batchId: 'web-21', order: { issue: 21, repo: 'acme/web' } }, t0);
    log.issue(
      { kind: 'route', batchId: 'web-21', recipe: 'stout', reason: 'label', source: 'label' },
      t0,
    );
    const { sanitize: _, ...shell } = f.shell({ fetch: api.fetch });
    const notices: DriverNotice[] = [];
    const opened: Opened = { lock: f.lock };
    const wired = await wireDriver(setup, shell, opened, {
      takes: () => true,
      say: () => {},
      report: (notice) => notices.push(notice),
    });
    await wired.driver.tick();
    return notices.map((notice) => ('error' in notice ? messageOf(notice.error) : notice.kind));
  };

  it("runs the Brewery's sanitizer brewer on the shell's runner over the parts, in the work root, with its models", async () => {
    const setup = {
      ...f.setup,
      models: claudeModels({ light: 'claude-haiku-5-5', standard: 'claude-sonnet-5-5' }),
      sanitizer: { brewer: sanitizerBrewer(), instructions: 'Clean.' },
    };
    const notices = await ticked(setup);
    const plan = f.plans.find(({ cwd }) => cwd.startsWith(join(setup.workRoot, 'sanitizer')));
    assert.ok(plan !== undefined, `no sanitizer run was planned: ${notices.join('; ')}`);
    assert.equal(plan.call.model, 'claude-sonnet-5-5');
    assert.ok(String(plan.prompt).includes(INJECTION), 'the comment is in the prompt');
    assert.ok(f.calls.includes(`runner ${setup.claude}`), f.calls.join(', '));
  });

  it('fails the check of the issue, saying so, when the Brewery has no sanitizer brewer', async () => {
    const errors = await ticked();
    assert.ok(
      errors.some((error) => /the Brewery has no sanitizer brewer/.test(error)),
      errors.join('\n'),
    );
    assert.ok(!f.plans.some(({ cwd }) => cwd.includes('sanitizer')));
  });

  it('is a function that fails with that when it is made from a setup with none', async () => {
    const sanitize = sanitizerOf(f.setup, { runner: f.shell().runner, clock: () => t0 });
    await assert.rejects(
      sanitize([{ part: issuePart, text: 'T' }]),
      /the Brewery has no sanitizer brewer/,
    );
    await assert.rejects(
      sanitize([{ part: commentPart(5), text: 'T' }]),
      /the Brewery has no sanitizer brewer/,
    );
  });
});

function sanitizerBrewer() {
  const { sanitizer } = withFiles([{ path: 'defaults/brewers/sanitizer.md', text: defaultFile }]);
  assert.ok(sanitizer !== undefined);
  return sanitizer.brewer;
}
