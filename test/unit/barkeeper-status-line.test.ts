// The status line of the Barkeeper's session: its text, what it reads of claude's status line
// input, and the program the session's settings run. The program runs in a worker thread, so no
// process starts.
//
// The input is written by hand, not captured, so its field names are unchecked against a running
// claude. To capture one, set a `statusLine` command that copies its standard input to a file, and
// open a session.

import assert from 'node:assert/strict';
import { once } from 'node:events';
import { text } from 'node:stream/consumers';
import { describe, it } from 'node:test';
import { Worker, type WorkerOptions } from 'node:worker_threads';
import { statusLine, statusLineText } from '../../src/brewers/barkeeper-status-line.ts';

const now = new Date('2026-10-15T12:00:00.000Z');
const HOUR_S = 3600;
const nowSeconds = now.getTime() / 1000;

/** claude's input after a few turns; `resetsAt` is when the 7-day window resets, in seconds. */
const given = (resetsAt = nowSeconds + 98 * HOUR_S) => ({
  session_id: 'ab12',
  // The folder shown is the workspace's current one; the others differ, so neither passes for it.
  cwd: '/work/started-here',
  model: { id: 'claude-opus-5-6', display_name: 'Opus 5.6' },
  workspace: { current_dir: '/work/acme-brewery', project_dir: '/work/acme-project' },
  version: '2.1.358',
  effort: { level: 'high' },
  cost: { total_cost_usd: 0.4, total_lines_added: 156, total_lines_removed: 23 },
  context_window: {
    context_window_size: 200_000,
    used_percentage: 8,
    remaining_percentage: 92,
    current_usage: {
      input_tokens: 1000,
      output_tokens: 500,
      cache_creation_input_tokens: 1000,
      cache_read_input_tokens: 8000,
    },
  },
  rate_limits: {
    five_hour: { used_percentage: 12, resets_at: nowSeconds + HOUR_S },
    seven_day: { used_percentage: 41.2, resets_at: resetsAt },
  },
});

const linesOf = (input: unknown): string =>
  statusLine(JSON.stringify(input), now).replace(/\n$/, '');

describe('the text of the status line', () => {
  it('holds every field on its two lines', () => {
    const shown = statusLineText({
      model: 'Opus 5.6',
      effort: 'high',
      contextUsed: 8,
      cacheHit: 91,
      cacheLeftMs: 4 * 60_000,
      weekUsed: 41,
      weekLeftMs: 98 * HOUR_S * 1000,
      folder: 'acme-brewery',
      added: 156,
      removed: 23,
      version: '2.1.358',
      newerVersion: '2.1.360',
    });
    assert.equal(
      shown.replace(/\n$/, ''),
      'barkeeper session + Opus 5.6 high | ctx 8% | cache 91% (4 min) | 7d 41% (4 d 2 h)\n' +
        '  acme-brewery +156 -23 | v2.1.358 -> 2.1.360',
    );
  });

  it('leaves out an effort, a time left, a line count and a newer version it has no value for', () => {
    const shown = statusLineText({
      model: 'Opus 5.6',
      contextUsed: 8,
      cacheHit: 91,
      weekUsed: 41,
      folder: 'acme-brewery',
      version: '2.1.358',
    });
    assert.equal(
      shown.replace(/\n$/, ''),
      'barkeeper session + Opus 5.6 | ctx 8% | cache 91% | 7d 41%\n  acme-brewery | v2.1.358',
    );
  });

  it('shows a time left under a day in hours and minutes, with no days', () => {
    const shown = statusLineText({ weekUsed: 41, weekLeftMs: 5.5 * HOUR_S * 1000 });
    assert.equal(shown.replace(/\n$/, ''), 'barkeeper session | 7d 41% (5 h 30 min)');
  });

  it('shows a time left of exactly one day as a day, not as 24 hours', () => {
    const shown = statusLineText({ weekUsed: 41, weekLeftMs: 24 * HOUR_S * 1000 });
    assert.equal(shown.replace(/\n$/, ''), 'barkeeper session | 7d 41% (1 d)');
  });

  it('is barkeeper session alone where it has no field', () => {
    assert.equal(statusLineText({}).replace(/\n$/, ''), 'barkeeper session');
  });

  it('shows a zero as the value it is', () => {
    const shown = statusLineText({
      contextUsed: 0,
      cacheHit: 0,
      weekUsed: 0,
      folder: 'acme-brewery',
      added: 0,
      removed: 0,
    });
    assert.equal(
      shown.replace(/\n$/, ''),
      'barkeeper session | ctx 0% | cache 0% | 7d 0%\n  acme-brewery +0 -0',
    );
  });
});

describe("what the status line reads of claude's input", () => {
  // The cache hit is what was read from the cache, of every input token of the latest call. This
  // input has no prompt_cache, so no time left for the cache shows; claude's input is taken to give
  // no newer version, so none shows.
  it('shows each value of an input with no prompt_cache, with no cache time left and no newer version', () => {
    assert.equal(
      linesOf(given()),
      'barkeeper session + Opus 5.6 high | ctx 8% | cache 80% | 7d 41% (4 d 2 h)\n' +
        '  acme-brewery +156 -23 | v2.1.358',
    );
  });

  it('leaves out what claude gives no value for before its first call', () => {
    const { effort: _, rate_limits: __, ...rest } = given();
    const input = {
      ...rest,
      cost: {},
      context_window: { used_percentage: null, current_usage: null },
    };
    assert.equal(linesOf(input), 'barkeeper session + Opus 5.6\n  acme-brewery | v2.1.358');
  });

  it('leaves out the cache hit where no input token was counted', () => {
    const current_usage = {
      input_tokens: 0,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 0,
    };
    const input = { ...given(), context_window: { used_percentage: 0, current_usage } };
    const [first] = linesOf(input).split('\n');
    assert.equal(first, 'barkeeper session + Opus 5.6 high | ctx 0% | 7d 41% (4 d 2 h)');
  });

  it('leaves out the time left of a 7-day window whose reset has passed', () => {
    const [first] = linesOf(given(nowSeconds - HOUR_S)).split('\n');
    assert.equal(first, 'barkeeper session + Opus 5.6 high | ctx 8% | cache 80% | 7d 41%');
  });

  it('leaves out the time left of a 7-day window that resets at this very moment', () => {
    const [first] = linesOf(given(nowSeconds)).split('\n');
    assert.equal(first, 'barkeeper session + Opus 5.6 high | ctx 8% | cache 80% | 7d 41%');
  });

  it('is barkeeper session alone for an input that is no status line input', () => {
    for (const input of ['', 'not json', 'null', '[]']) {
      assert.equal(statusLine(input, now).replace(/\n$/, ''), 'barkeeper session', input);
    }
  });
});

const PROGRAM = new URL('../../src/brewers/barkeeper-status-line-main.ts', import.meta.url);

/** How a thread ends that runs `code` with `input` on its stdin. */
const run = async (
  code: string | URL,
  { input, ...options }: WorkerOptions & { input?: string },
) => {
  const worker = new Worker(code, {
    ...options,
    execArgv: [],
    stdin: true,
    stdout: true,
    stderr: true,
  });
  worker.stdin?.end(input);
  const [[exitCode], stdout, stderr] = await Promise.all([
    once(worker, 'exit'),
    text(worker.stdout),
    text(worker.stderr),
  ]);
  return [exitCode, stdout, stderr] as const;
};

describe("the status line's program", () => {
  it('prints the lines of the input on its standard input', async () => {
    // Far ahead of any clock the program reads.
    const input = JSON.stringify(given(Date.UTC(2100, 0, 1) / 1000));
    const [exitCode, stdout, stderr] = await run(PROGRAM, { input });
    assert.equal(exitCode, 0, stderr);
    assert.match(stdout, /^barkeeper session \+ Opus 5\.6 high \| ctx 8% \| cache 80% \| /);
    assert.match(
      stdout,
      /\| 7d 41% \(\d+ d(?: \d+ h)?\)\n {2}acme-brewery \+156 -23 \| v2\.1\.358/,
    );
  });

  it('prints nothing and ends with exit code 0 when another module imports it', async () => {
    const imports = `import(${JSON.stringify(PROGRAM.href)}).then(() => process.stdout.write('imported'))`;
    const [exitCode, stdout, stderr] = await run(imports, { eval: true });
    assert.deepEqual([exitCode, stdout], [0, 'imported'], stderr);
  });
});

describe("the prompt cache in claude's input", () => {
  const firstLineOf = (input: unknown) => linesOf(input).split('\n')[0];

  it('shows the time left until the prompt cache expires', () => {
    const input = { ...given(), prompt_cache: { expires_at: nowSeconds + 240 } };
    assert.equal(
      firstLineOf(input),
      'barkeeper session + Opus 5.6 high | ctx 8% | cache 80% (4 min) | 7d 41% (4 d 2 h)',
    );
  });

  it('rounds the minutes left of the prompt cache up to a whole number: regression test', () => {
    // One second past a minute: rounding down or to the nearest minute would show 1.
    const input = { ...given(), prompt_cache: { expires_at: nowSeconds + 61 } };
    assert.equal(
      firstLineOf(input),
      'barkeeper session + Opus 5.6 high | ctx 8% | cache 80% (2 min) | 7d 41% (4 d 2 h)',
    );
  });

  it('leaves out the time left of a cache that expires now, has expired or has no expiry', () => {
    for (const expires_at of [nowSeconds, nowSeconds - 60, null]) {
      const input = { ...given(), prompt_cache: { expires_at } };
      assert.equal(
        firstLineOf(input),
        'barkeeper session + Opus 5.6 high | ctx 8% | cache 80% | 7d 41% (4 d 2 h)',
        String(expires_at),
      );
    }
  });

  it('leaves out the cache hit alone where any of the token counts is missing or null', () => {
    const { current_usage, ...window } = given().context_window;
    for (const name of ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']) {
      for (const value of [undefined, null]) {
        const usage = { ...current_usage, [name]: value };
        const input = { ...given(), context_window: { ...window, current_usage: usage } };
        assert.equal(
          linesOf(input),
          'barkeeper session + Opus 5.6 high | ctx 8% | 7d 41% (4 d 2 h)\n' +
            '  acme-brewery +156 -23 | v2.1.358',
          `${name} ${value}`,
        );
      }
    }
  });
});
