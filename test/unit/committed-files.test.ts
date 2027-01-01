// What serve's shell says the checkouts' commits hold of a step's files, on a fake git. Its
// answers are written by hand in the form `rev-parse`, `ls-tree -z`, `for-each-ref --contains` and
// `remote get-url` print them; no process starts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { serveSetup } from '../../src/cli/serve-config.ts';
import { serveShell } from '../../src/cli/serve-shell.ts';
import type { Committed } from '../../src/engine/step-files.ts';
import { failed, fakeGit, ok } from '../helpers/attempt-worktrees.ts';
import { serveInputs } from '../helpers/serve-brewery.ts';

const BREWERY = '/srv/brewery';
const CODE = '/opt/foedrum';

interface Checkout {
  head: string;
  /** The blob id of each file HEAD holds, by its path. */
  files: Readonly<Record<string, string>>;
  /** The remote branches that have HEAD, as `git branch -r` lists them. */
  branches: string;
  origin: string;
}

const brewery: Checkout = {
  head: 'b'.repeat(40),
  files: { 'recipes/pale.jsonc': '1'.repeat(40) },
  branches: '  origin/main\n',
  origin: 'https://github.com/acme/brewery.git\n',
};
const foedrum: Checkout = {
  head: 'd'.repeat(40),
  files: { 'defaults/lenses/diff/hops.md': '2'.repeat(40) },
  branches: '  origin/main\n',
  origin: 'git@github.com:acme/foedrum.git\n',
};

/** The shell's `committed` over a git that answers for the checkouts in `folders`. */
const committedOver = (
  folders: Readonly<Record<string, Checkout>>,
  { code }: { code: string | undefined } = { code: CODE },
): Committed => {
  const ready = serveSetup(serveInputs());
  const setup = ready.kind === 'ready' ? ready.setup : assert.fail(ready.problems.join('; '));
  const { git } = fakeGit((cwd, args) => {
    const at = folders[cwd];
    if (at === undefined) return failed('fatal: not a git repository\n');
    const has = (word: string) => args.includes(word);
    if (has('rev-parse')) {
      const named = args.find((arg) => arg.includes(':'))?.split(':')[1];
      if (named === undefined) return ok(`${at.head}\n`);
      const blob = at.files[named];
      return blob === undefined ? failed() : ok(`${blob}\n`);
    }
    if (has('ls-tree')) {
      const path = args.at(-1) ?? '';
      const blob = at.files[path];
      const size = has('-l') ? '      12' : '';
      return ok(blob === undefined ? '' : `100644 blob ${blob}${size}\t${path}\0`);
    }
    if (has('branch') || has('for-each-ref')) {
      // Only origin's branches that hold HEAD say that the linked repository has it: another
      // remote, such as a fork, may hold a commit that origin does not.
      const holdsHead =
        has(`--contains=${at.head}`) || args[args.indexOf('--contains') + 1] === at.head;
      const ofOrigin =
        has('refs/remotes/origin/') ||
        has('refs/remotes/origin') ||
        ((has('-r') || has('--remotes')) && has('origin/*'));
      return holdsHead && ofOrigin ? ok(at.branches) : undefined;
    }
    if (has('get-url') || has('remote.origin.url')) return ok(at.origin);
    return undefined;
  });
  const shell = serveShell(setup, {
    root: BREWERY,
    git,
    out: () => {},
    listen: () => {},
    checkout: () => code,
  });
  return shell.committed ?? assert.fail('the shell says nothing of its checkouts');
};

const both = { [BREWERY]: brewery, [CODE]: foedrum };

describe('what serve’s shell says a checkout’s commit holds', () => {
  it('gives the commit, the blob and the GitHub repository, of the Brewery’s checkout or Foedrum’s', async () => {
    const committed = committedOver(both);

    assert.deepStrictEqual(await committed('brewery', 'recipes/pale.jsonc'), {
      commit: brewery.head,
      blob: '1'.repeat(40),
      repo: 'acme/brewery',
    });
    assert.deepStrictEqual(await committed('default', 'defaults/lenses/diff/hops.md'), {
      commit: foedrum.head,
      blob: '2'.repeat(40),
      repo: 'acme/foedrum',
    });
  });

  it('gives no repository for a commit that no remote branch has', async () => {
    const committed = committedOver({ [BREWERY]: { ...brewery, branches: '' } });

    assert.deepStrictEqual(await committed('brewery', 'recipes/pale.jsonc'), {
      commit: brewery.head,
      blob: '1'.repeat(40),
    });
  });

  it('gives no repository for a commit whose remote is not on GitHub', async () => {
    const origin = 'https://gitlab.com/acme/brewery.git\n';
    const committed = committedOver({ [BREWERY]: { ...brewery, origin } });

    assert.deepStrictEqual(await committed('brewery', 'recipes/pale.jsonc'), {
      commit: brewery.head,
      blob: '1'.repeat(40),
    });
  });

  it('gives nothing for a file the commit does not have', async () => {
    const committed = committedOver(both);

    assert.equal(await committed('brewery', 'recipes/new.jsonc'), undefined);
  });

  it('gives nothing for a default when Foedrum runs from no checkout', async () => {
    const committed = committedOver(both, { code: undefined });

    assert.equal(await committed('default', 'defaults/lenses/diff/hops.md'), undefined);
  });
});
