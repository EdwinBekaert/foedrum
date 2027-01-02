// The docs that describe the Barkeeper: the surface, the kinds it can be handed, the commands
// and events, what an unset variable leaves open, what can steer it, and a new ADR that records
// why. Pure: it reads the repository's Markdown, no process starts.

import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { type Standing, standingTable } from '../../src/engine/barkeeper.ts';
import { ALL_KINDS } from '../helpers/barkeeper.ts';

const root = join(import.meta.dirname, '..', '..');
const read = (...path: string[]) => readFileSync(join(root, ...path), 'utf8');

/** Paragraphs and list items: what one claim of a page is written in. */
const blocks = (text: string) => text.split(/\n\s*\n|\n(?=- )/);

const linesNaming = (text: string, word: string) =>
  text
    .split('\n')
    .filter((line) => line.includes(word))
    .join('\n');

describe('the commands page and the Barkeeper', () => {
  const commands = () => read('docs', 'design', 'humans', 'commands.md');

  it('names the variable that sets the surface, and the grant and revoke commands', () => {
    for (const said of ['FOEDRUM_SURFACE', 'foedrum grant', 'foedrum revoke']) {
      assert.ok(commands().includes(said), `commands.md does not say ${said}`);
    }
  });

  it('has a table row for each kind the engineer can hand over', () => {
    const rows = commands()
      .split('\n')
      .filter((line) => line.startsWith('|'));
    const missing = ALL_KINDS.filter(
      (kind) => !rows.some((row) => new RegExp(`\\b${kind}\\b`).test(row)),
    );
    assert.deepEqual(missing, []);
  });

  it('says which commits the Barkeeper’s rewind takes', () => {
    const found = blocks(commands()).some(
      (block) =>
        /Barkeeper/.test(block) &&
        /rewind/.test(block) &&
        /first-parent/.test(block) &&
        /attempt/.test(block),
    );
    assert.ok(found, 'commands.md does not say which commits the Barkeeper’s rewind takes');
  });

  it('lists the commands of the real proof in order', () => {
    const typed = [...commands().matchAll(/foedrum (answer|grant|revoke|replay)\b/g)]
      .map((match) => match[1])
      .join(' ');
    // refused, handed over, answered, taken back, refused again, replay
    assert.ok(
      typed.includes('answer grant answer revoke answer replay'),
      `commands.md names them in another order: ${typed}`,
    );
  });
});

describe('the events page and the Barkeeper', () => {
  it('has a row for each event of a right and of a refusal', () => {
    const page = read('docs', 'design', 'engine', 'events.md');
    for (const type of ['right.granted', 'right.revoked', 'command.refused']) {
      assert.ok(
        page.split('\n').some((line) => line.startsWith(`| \`${type}\` |`)),
        `events.md has no row for ${type}`,
      );
    }
  });
});

describe('the pages that say who may do what, and the Barkeeper', () => {
  const pages = [
    ['docs', 'design', 'security.md'],
    ['docs', 'trust-boundaries.md'],
    ['docs', 'glossary.md'],
  ];

  for (const path of pages) {
    it(`${path.at(-1)} names the Barkeeper, its rights and the hole of an unset variable`, () => {
      const text = read(...path);
      const said = linesNaming(text, 'Barkeeper');
      assert.ok(said !== '', 'the page does not name the Barkeeper');
      assert.match(said, /\bright/i);
      assert.ok(
        blocks(text).some(
          (block) => /FOEDRUM_SURFACE|variable/.test(block) && /\bunset\b|not set/i.test(block),
        ),
        'the page does not say what an unset variable leaves open',
      );
    });
  }

  const security = () => blocks(read('docs', 'design', 'security.md'));

  it('security.md says the reading commands print text that can steer the Barkeeper', () => {
    assert.ok(
      security().some((block) =>
        [/Barkeeper/, /reading/i, /issue/i, /brewer/i, /steer/i].every((word) => word.test(block)),
      ),
      'security.md does not say that issue and brewer text can steer the Barkeeper',
    );
  });

  it('security.md names the rights and the kinds never handed over as what limits it', () => {
    assert.ok(
      security().some((block) =>
        [/steer/i, /\bright/i, /\bkinds?\b/i, /never|cannot/i, /hand(ed)? over/i].every((word) =>
          word.test(block),
        ),
      ),
      'security.md does not say what limits the steering',
    );
  });

  it('the row on a brewer’s note no longer says a handover reaches the cropper’s prompt alone', () => {
    const row = read('docs', 'trust-boundaries.md')
      .split('\n')
      .find(
        (line) =>
          line.startsWith('| A brewer’s note steering') ||
          line.startsWith("| A brewer's note steering"),
      );
    assert.ok(row !== undefined, 'trust-boundaries.md has no row on a brewer’s note');
    assert.doesNotMatch(row, /the one prompt a handover reaches is the cropper/);
    assert.match(row, /Barkeeper/);
  });
});

/** The tables of a page, each as its header and rows of cells, without the line under the header. */
const tables = (text: string): string[][][] => {
  const found: string[][][] = [];
  let open: string[][] | undefined;
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) {
      open = undefined;
      continue;
    }
    if (open === undefined) {
      open = [];
      found.push(open);
    }
    if (/^\|[\s:|-]+$/.test(line)) continue;
    const inner = line.slice(1, line.lastIndexOf('|'));
    open.push(inner.split('|').map((cell) => cell.replaceAll('`', '').trim()));
  }
  return found;
};

/** A link to the commands page in a block that speaks of what stands. */
const linksWhatStands = (text: string): boolean =>
  blocks(text).some(
    (block) => /\]\([^)]*commands\.md[^)]*\)/.test(block) && /\bstand/i.test(block),
  );

describe('the pages of what the Barkeeper decided', () => {
  const commands = () => read('docs', 'design', 'humans', 'commands.md');
  const events = () => read('docs', 'design', 'engine', 'events.md');
  const security = () => read('docs', 'design', 'security.md');

  it('commands.md says a change takes --reason and that foedrum decisions lists what was decided', () => {
    for (const said of ['--reason', 'foedrum decisions']) {
      assert.ok(commands().includes(said), `commands.md does not say ${said}`);
    }
  });

  it('commands.md shows the table of what stands, cell for cell as the code holds it', () => {
    const { columns, rows } = standingTable();
    const names = Object.keys(columns);
    const shown = tables(commands()).find(([header]) =>
      names.every((name) => header?.includes(name)),
    );
    assert.ok(shown, 'commands.md has no table with the columns of what stands');
    const [header = [], ...body] = shown;
    // A cell of the page starts with what it does; what follows is its wording.
    const inDocs = body.map(([decision, ...cells]) => [
      decision,
      Object.fromEntries(
        cells.map((cell, i) => [header[i + 1], cell.match(/^(refused|accepted)\b/)?.[1] ?? cell]),
      ),
    ]);
    const kind = (cell: Standing) => ('refused' in cell ? 'refused' : 'accepted');
    const inCode = rows.map(({ decision, cells }) => [
      decision,
      Object.fromEntries(Object.entries(cells).map(([column, cell]) => [column, kind(cell)])),
    ]);
    assert.equal(inDocs.length, inCode.length);
    assert.deepEqual(Object.fromEntries(inDocs), Object.fromEntries(inCode));
  });

  it('events.md has a row for a decision of the Barkeeper, with its reason', () => {
    const row = events()
      .split('\n')
      .find((line) => line.startsWith('| `barkeeper.decided` |'));
    assert.ok(row !== undefined, 'events.md has no row for barkeeper.decided');
    assert.match(row, /\breason\b/i);
  });

  it('events.md has a row for an order that is over', () => {
    assert.ok(
      events()
        .split('\n')
        .some((line) => line.startsWith('| `order.ended` |')),
      'events.md has no row for order.ended',
    );
  });

  it('security.md says the reason of a decision reaches the state branch', () => {
    assert.ok(
      blocks(security()).some((block) =>
        [/Barkeeper/, /decision|decid/i, /\breason\b/i, /state branch/i].every((word) =>
          word.test(block),
        ),
      ),
      'security.md does not say where a decision’s reason goes',
    );
  });

  for (const [name, page] of [
    ['events.md', events],
    ['security.md', security],
  ] as const) {
    it(`${name} links the commands page for what stands`, () => {
      assert.ok(linksWhatStands(page()), `${name} does not link what stands`);
    });
  }

  it('one ADR numbered 2226b, titled with its number, records why', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2226b-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 2226b`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 2226b\. \S/);
    assert.match(text, /Barkeeper/);
    assert.match(text, /decision|decid/i);
  });
});

describe('the pages of the Barkeeper’s picks', () => {
  /** What the count means: how often the two agreed, which says nothing of who was right. */
  const agreementOnly = [/\bpicks?\b/i, /how often they agreed/i, /not who (was|is) right/i];
  const says = (text: string, words: readonly RegExp[]): boolean =>
    blocks(text).some((block) => words.every((word) => word.test(block)));

  it('commands.md names pick and picks, and says the count is how often they agreed', () => {
    const page = read('docs', 'design', 'humans', 'commands.md');
    for (const said of ['foedrum pick ', 'foedrum picks']) {
      assert.ok(page.includes(said), `commands.md does not say ${said}`);
    }
    assert.ok(says(page, agreementOnly), 'commands.md does not say what the count means');
  });

  it('events.md has a row for a pick and for its comparison, and says what the count means', () => {
    const page = read('docs', 'design', 'engine', 'events.md');
    for (const type of ['barkeeper.picked', 'barkeeper.compared']) {
      assert.ok(
        page.split('\n').some((line) => line.startsWith(`| \`${type}\` |`)),
        `events.md has no row for ${type}`,
      );
    }
    assert.ok(says(page, agreementOnly), 'events.md does not say what the count means');
  });

  it('one ADR numbered 2226e, titled with its number, records why', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2226e-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 2226e`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 2226e\. \S/);
    assert.match(text, /\bpicks?\b/i);
    assert.match(text, /\bagree/i);
    assert.match(text, /not who (was|is) right/i);
  });
});

describe('the pages of foedrum once', () => {
  /** Whether one block of the page at `path` holds each of `words`. */
  const says = (path: readonly string[], words: readonly RegExp[]): boolean =>
    blocks(read(...path)).some((block) => words.every((word) => word.test(block)));

  it('commands.md says foedrum once runs a command as one the engineer asked for', () => {
    const words = [/foedrum once\b/, /engineer/i, /Barkeeper/];
    assert.ok(says(['docs', 'design', 'humans', 'commands.md'], words));
  });

  it('commands.md says how the lines about a command of the Barkeeper end', () => {
    const page = read('docs', 'design', 'humans', 'commands.md');
    assert.match(page, /\bby barkeeper\b/);
    assert.match(page, /\btyped by barkeeper\b/);
  });

  it('github.md says who the comments name for what the Barkeeper typed', () => {
    const page = ['docs', 'design', 'humans', 'github.md'];
    assert.ok(says(page, [/Barkeeper/, /foedrum once|`once`/]));
  });

  it("brewers.md says a brewer reads whose a decision is, and that a person's wins", () => {
    const words = [/Barkeeper/, /decision/i, /person/i, /\bwins\b/i];
    assert.ok(says(['docs', 'design', 'recipes', 'brewers.md'], words));
  });

  it('security.md says what `the engineer asked` rests on, which Foedrum cannot check', () => {
    const words = [/the engineer asked/i, /permission rule/i, /cannot check/i, /Barkeeper/];
    assert.ok(says(['docs', 'design', 'security.md'], words));
  });

  it('one ADR numbered 2226c, titled with its number, records why', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2226c-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 2226c`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 2226c\. \S/);
    assert.match(text, /foedrum once\b/);
  });
});

describe('the pages of the hand steps, the four counts and the helpers', () => {
  const holds = (path: readonly string[], words: readonly RegExp[]): void => {
    const found = blocks(read(...path)).some((block) => words.every((word) => word.test(block)));
    assert.ok(found, `${path.join('/')} holds no block with ${words.join(' and ')}`);
  };
  const commands = ['docs', 'design', 'humans', 'commands.md'];
  const barkeeper = ['docs', 'design', 'humans', 'barkeeper.md'];
  const security = ['docs', 'design', 'security.md'];

  it('commands.md names foedrum todo and foedrum helper', () => {
    holds(commands, [/foedrum todo\b/]);
    holds(commands, [/foedrum helper\b/]);
  });

  it('commands.md says in the row of settings that it covers all four counts', () => {
    const row = read(...commands)
      .split('\n')
      .filter((line) => line.startsWith('| `settings` |'))
      .join('\n');
    assert.match(row, /open.?orders/i);
    assert.match(row, /review/i);
  });

  it("the Barkeeper's page says what lists the hand steps and what a helper may read", () => {
    holds(barkeeper, [/foedrum todo\b/]);
    holds(barkeeper, [/helper/i, /models\.jsonc|denied/i]);
  });

  it('configuration.md names helperConcurrency', () => {
    holds(['docs', 'design', 'recipes', 'configuration.md'], [/helperConcurrency/]);
  });

  it('security.md says which counts settings covers, and what a helper cannot do', () => {
    holds(security, [/`settings`/, /openOrders|open-orders/, /reviewConcurrency|--reviews/]);
    holds(security, [/helper/i, /\bweb\b/i, /\bshell\b|\bedit\b|\bcommand/i]);
  });

  it('trust-boundaries.md names the text that reaches a helper', () => {
    holds(['docs', 'trust-boundaries.md'], [/foedrum helper\b/]);
  });

  it('one ADR numbered 1211h, titled with its number, records why', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('1211h-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 1211h`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 1211h\. \S/);
  });
});

describe('the pages of the kinds settings and nipper', () => {
  const commands = () => read('docs', 'design', 'humans', 'commands.md');
  const security = () => read('docs', 'design', 'security.md');
  /** Whether one block of `text` holds each of `words`. */
  const holds = (text: string, words: readonly RegExp[]): boolean =>
    blocks(text).some((block) => words.every((word) => word.test(block)));
  /** The rows of the table of kinds for `kind`. */
  const rowOf = (kind: string): string =>
    commands()
      .split('\n')
      .filter((line) => line.startsWith(`| \`${kind}\` |`))
      .join('\n');

  it('commands.md says in the row of each kind what its right covers', () => {
    assert.match(rowOf('settings'), /\bconcurrency\b/);
    assert.match(rowOf('nipper'), /\bnip\b/);
  });

  it('commands.md no longer lists concurrency among the refused commands', () => {
    const [line = ''] = commands()
      .split('\n')
      .filter((each) => each.startsWith('- **Refused**'));
    assert.match(line, /`order`/);
    assert.doesNotMatch(line, /`concurrency`/);
  });

  const pages = [
    ['commands.md', commands],
    ['security.md', security],
  ] as const;
  for (const [name, page] of pages) {
    it(`${name} says what settings covers and what it leaves out`, () => {
      const words = [/`settings`/, /concurrency/, /grant|right|rule/i, /\bnot?\b|never|cannot/i];
      assert.ok(holds(page(), words), `${name} does not say what settings leaves out`);
    });

    it(`${name} says what nipper covers and what it leaves out`, () => {
      const words = [/`nipper`/, /\bnip\b/, /\busers\b/, /\bnot?\b|never|refus/i];
      assert.ok(holds(page(), words), `${name} does not say what nipper leaves out`);
    });
  }

  it('security.md says an issue the Barkeeper filed carries the engineer’s login, which the check does not catch', () => {
    const words = [
      /Barkeeper/,
      /\bissue\b/,
      /\bfile[ds]?\b/i,
      /engineer['’]s login/,
      /(not|never) (catch|caught)|passes/i,
    ];
    assert.ok(holds(security(), words), 'security.md does not say what the check misses');
  });

  it('security.md says a command that files issues for the Barkeeper must record each, which nipper must refuse', () => {
    const words = [/command/i, /\bfiles? issues\b/i, /record/i, /`?nipper`?/, /must/, /refuse/i];
    assert.ok(holds(security(), words), 'security.md does not bind a command that files issues');
  });

  it('one ADR numbered 2226d records why, and amends each record whose rule it changes', () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2226d-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 2226d`);
    const text = read('docs', 'adr', found[0] ?? '');
    assert.match(text.split('\n')[0] ?? '', /^# 2226d\. \S/);
    assert.match(text, /\bsettings\b/);
    assert.match(text, /\bnipper\b/);
    const status = text.split('\n').find((line) => line.startsWith('Date:')) ?? '';
    for (const amended of ['2226a', '2226b', '2226c']) {
      assert.match(status, new RegExp(`Amends .*\\b${amended}\\b`), `it does not amend ${amended}`);
    }
  });
});

describe('the ADR of the Barkeeper’s rights', () => {
  const record = () => {
    const found = readdirSync(join(root, 'docs', 'adr')).filter((name) =>
      name.startsWith('2226a-'),
    );
    assert.equal(found.length, 1, `docs/adr/ holds ${found.length} records numbered 2226a`);
    return read('docs', 'adr', found[0] ?? '');
  };

  it('is the one record numbered 2226a, titled with its number', () => {
    assert.match(record().split('\n')[0] ?? '', /^# 2226a\. \S/);
  });

  it('records the Barkeeper, its rights and the variable that sets its surface', () => {
    const text = record();
    assert.match(text, /Barkeeper/);
    assert.match(text, /\bright/i);
    assert.match(text, /FOEDRUM_SURFACE/);
  });
});
