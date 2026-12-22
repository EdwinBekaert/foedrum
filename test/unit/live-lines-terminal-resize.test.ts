// What serve's live lines do when their window gets narrower (#1993), beyond the lines the screen
// holds: when the scrollback is cleared, in which write, and which resize handlers stay on the
// stream. The tmux screen model is test/helpers/tmux-screen.ts.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { liveLinesTerminal } from '../../src/cli/live-terminal.ts';
import { cuedTimers } from '../helpers/load.ts';
import { batchLine, held, batchLines as lines, tmuxScreen } from '../helpers/tmux-screen.ts';

const CLEAR_SCROLLBACK = '\x1b[3J';

/** The writes among `writes` that clear the scrollback. */
const scrollbackClears = (writes: readonly string[]): string[] =>
  writes.filter((text) => text.includes(CLEAR_SCROLLBACK));

/**
 * Asserts that `screen` ends in the three lines drawn at 100 columns with nothing but lasting lines
 * above them: no row of the lines drawn at 185, their wrapped ends included.
 */
const assertRedrawnAt100 = (screen: ReturnType<typeof tmuxScreen>): void => {
  assert.deepEqual(
    held(screen)
      .slice(0, -3)
      .filter((row) => !row.startsWith('foedrum serve:')),
    [],
    'no row of the lines drawn at 185 columns is left',
  );
  assert.deepEqual(held(screen).slice(-3), lines(99, '/'));
};

/** The bytes of a frame of `drawn` that first goes `up` screen rows back. */
const frame = (drawn: readonly string[], up: number): string =>
  `\x1b[${up}A\r${drawn.map((line) => `${line}\x1b[K`).join('\n')}\x1b[J`;

/** The cursor moves that reach `screen` from now on. */
const movesOf = (screen: ReturnType<typeof tmuxScreen>): string[] => {
  const moves: string[] = [];
  const move = screen.stream.moveCursor;
  screen.stream.moveCursor = (dx, dy) => {
    moves.push(`${dx},${dy}`);
    return move(dx, dy);
  };
  return moves;
};

/** Live lines over a tmux screen `columns` wide and `height` high, and every write to it. */
const recorded = (columns: number, height?: number) => {
  const screen = tmuxScreen(columns, height);
  const writes: string[] = [];
  const write = screen.stream.write;
  screen.stream.write = (text) => {
    writes.push(text);
    return write(text);
  };
  const timers = cuedTimers();
  const terminal = liveLinesTerminal(screen.stream, { TERM: 'xterm' }, 'linux', timers);
  assert.ok(terminal, 'a terminal is given');
  return { screen, terminal, timers, writes };
};

const started = (columns = 185, length = 130) => {
  const live = recorded(columns);
  live.terminal.redraw(lines(length));
  live.writes.length = 0;
  return live;
};

describe('liveLinesTerminal: the scrollback a narrower window pushed rows into (#1993)', () => {
  it('clears the scrollback in the write of the frame when the lines take more rows at the new width', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(writes, [`${CLEAR_SCROLLBACK}${frame(lines(99, '/'), 5)}`]);
  });

  it('leaves the scrollback alone when the window gets narrower and the lines take no more rows', () => {
    const { screen, terminal, writes } = started();
    screen.resize(140);
    terminal.redraw(lines(130, '/'));
    assert.deepEqual(writes, [frame(lines(130, '/'), 2)]);
  });

  it('clears the scrollback once, not again at a frame after it', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    writes.length = 0;
    terminal.redraw(lines(99, '-'));
    assert.deepEqual(scrollbackClears(writes), []);
  });

  it('clears the scrollback while the lines are taken off, before any frame draws them again', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    terminal.clear();
    assert.deepEqual(held(screen), []);
    assert.deepEqual(writes, [CLEAR_SCROLLBACK]);
  });

  it('leaves no copy of the live lines when a lasting line is printed right after tmux got narrower', () => {
    const { screen, terminal, timers } = started();
    const lasting = 'foedrum serve: #14 opened pull request #3';
    screen.resize(100);
    terminal.print(lasting);
    assert.deepEqual(held(screen), [lasting]);
    terminal.redraw(lines(99, '/'));
    timers.fire();
    assert.deepEqual(held(screen), [lasting, ...lines(99, '/')]);
  });

  it('keeps the lasting lines that went into the scrollback when the lines are drawn again after the clear for a narrower window', () => {
    const { screen, terminal, timers } = started();
    const lasting = Array.from(
      { length: 40 },
      (_, index) => `foedrum serve: #${index + 100} opened pull request`,
    );
    screen.resize(100);
    terminal.print(lasting[0] ?? '');
    terminal.redraw(lines(99, '/'));
    for (const line of lasting.slice(1)) terminal.print(line);
    assert.ok(screen.scrollback().length > 0, 'the lasting lines went above the screen');
    timers.fire();
    assert.deepEqual(held(screen), [...lasting, ...lines(99, '/')]);
  });

  it('clears the scrollback against the width the lines were drawn at last, not the width they were first drawn at', () => {
    const { screen, terminal } = started(100, 99);
    screen.resize(185);
    terminal.redraw(lines(150));
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(held(screen), lines(99, '/'));
  });

  it('clears the scrollback of a window that got narrower and wider again before the lines were drawn', () => {
    const { screen, terminal, writes } = started();
    screen.resize(100);
    screen.resize(185);
    terminal.redraw(lines(130, '/'));
    assert.equal(writes.length, 1);
    assert.ok(writes[0]?.startsWith(CLEAR_SCROLLBACK));
  });
});

/** `count` lasting lines of 90 characters, which a window of 100 columns does not rewrap. */
const history = (count: number): string[] =>
  Array.from({ length: count }, (_, index) =>
    `foedrum serve: #${index + 100} opened pull request`.padEnd(90, '.'),
  );

/** Serve that printed `count` lasting lines, then drew its three lines under them at 185 columns. */
const afterHistory = (count: number, height?: number) => {
  const live = recorded(185, height);
  const lasting = history(count);
  for (const line of lasting) live.terminal.print(line);
  live.terminal.redraw(lines(130));
  live.timers.fire();
  live.writes.length = 0;
  return { ...live, lasting };
};

describe('liveLinesTerminal: a lasting line over lines drawn at the top of the screen (#1993)', () => {
  it('leaves no copy of the lines when a lasting line is printed over lines a narrower window drew from row 0', () => {
    const { screen, terminal, timers } = started();
    const lasting = 'foedrum serve: #14 opened pull request #3';
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    terminal.print(lasting);
    terminal.redraw(lines(99, '-'));
    timers.fire();
    assert.deepEqual(held(screen), [lasting, ...lines(99, '-')]);
  });

  it('clears the lines with the clear below from the top left corner only while they may start at row 0', () => {
    const { screen, terminal, timers } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    terminal.print('first');
    timers.fire();
    const moves = movesOf(screen);
    terminal.print('second');
    assert.deepEqual(moves, ['0,-2']);
    timers.fire();
    assert.deepEqual(held(screen), ['first', 'second', ...lines(99, '/')]);
  });

  it('clears the lines from the second column when a narrower window rewraps no more rows of them and they start at row 0', () => {
    const { screen, terminal } = started();
    screen.resize(140);
    const moves = movesOf(screen);
    terminal.print('first');
    assert.deepEqual(moves, ['0,-2', '1,0']);
  });

  it('clears from the second column when the shown lines start at row 0 without a pushed frame', () => {
    // Serve started at the window's top row: its first lines are on rows 0 to 2.
    const { screen, terminal, timers } = recorded(185);
    terminal.redraw(lines(130));
    terminal.print('foedrum serve: #14 opened pull request #3');
    terminal.redraw(lines(130, '/'));
    timers.fire();
    assert.deepEqual(held(screen), [
      'foedrum serve: #14 opened pull request #3',
      ...lines(130, '/'),
    ]);
  });

  it('leaves no copy of the lines when a narrower window only just brings them to row 0 and a lasting line is printed', () => {
    const { screen, terminal, timers, lasting } = afterHistory(3);
    screen.resize(100);
    assert.deepEqual(screen.scrollback(), lasting, 'only the lasting lines went above the screen');
    terminal.print('foedrum serve: #14 opened pull request #3');
    terminal.redraw(lines(99, '/'));
    timers.fire();
    assert.deepEqual(held(screen), [
      ...lasting,
      'foedrum serve: #14 opened pull request #3',
      ...lines(99, '/'),
    ]);
  });

  it('leaves no copy of the lines when they are cleared after a second frame drew them from row 0', () => {
    const { screen, terminal } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    terminal.redraw(lines(99, '-'));
    terminal.clear();
    assert.deepEqual(held(screen), []);
  });

  it('leaves no copy of the lines when a wider window takes back rows of lines a narrower one drew from row 0', () => {
    const { screen, terminal } = started();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    screen.resize(185);
    terminal.clear();
    assert.deepEqual(held(screen), []);
  });
});

describe('liveLinesTerminal: the scrollback is cleared only for rows of the lines (#1993)', () => {
  it('keeps the lasting lines in the scrollback when a narrower window pushes only them above the screen', () => {
    const { screen, terminal, writes, lasting } = afterHistory(40);
    assert.ok(screen.scrollback().length > 0, 'the history went above the screen');
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(scrollbackClears(writes), []);
    assert.deepEqual(held(screen), [...lasting, ...lines(99, '/')]);
  });

  it('keeps the lasting lines in the scrollback when the lines are cleared after such a window', () => {
    const { screen, terminal, lasting } = afterHistory(40);
    screen.resize(100);
    terminal.clear();
    assert.deepEqual(held(screen), lasting);
  });

  it('clears the scrollback when the window is so short that the lines reach above its top', () => {
    const { screen, terminal, writes } = afterHistory(40);
    screen.stream.rows = 4;
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.ok(writes[0]?.startsWith(CLEAR_SCROLLBACK));
  });

  it('clears the scrollback when the height of the window is not known', () => {
    const { screen, terminal, writes } = afterHistory(40);
    screen.stream.rows = undefined;
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.ok(writes[0]?.startsWith(CLEAR_SCROLLBACK));
  });

  it('clears the scrollback when too few lasting lines went before the lines to keep them from the top', () => {
    const { screen, terminal, writes } = afterHistory(1);
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.ok(writes[0]?.startsWith(CLEAR_SCROLLBACK));
  });

  it('leaves no copy of the lines when a narrower window brings them one row above the top of a short screen', () => {
    const { screen, terminal } = afterHistory(10, 5);
    screen.resize(100);
    assert.equal(screen.scrollback().at(-1), lines(130)[0]?.slice(0, 100));
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(held(screen), lines(99, '/'));
  });

  it('keeps the lasting lines in the scrollback when the window gets narrower, no line wrapping, after a frame drawn while its height was not known', () => {
    const { screen, terminal, lasting } = afterHistory(40);
    screen.stream.rows = undefined;
    terminal.redraw(lines(130, '-'));
    screen.stream.rows = 30;
    screen.resize(140);
    terminal.redraw(lines(130, '/'));
    assert.deepEqual(held(screen), [...lasting, ...lines(130, '/')]);
  });

  it('counts the rows of the lines from where a narrower window left them once they were cleared', () => {
    const { screen, terminal } = afterHistory(3);
    screen.resize(100);
    terminal.clear();
    terminal.redraw(lines(99, '/'));
    screen.resize(50);
    terminal.redraw(lines(49, '-'));
    assert.deepEqual(held(screen), lines(49, '-'));
  });

  it('counts the rows of the lines from where a narrower window left them once they were drawn again', () => {
    const { screen, terminal } = afterHistory(4);
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    screen.resize(50);
    terminal.redraw(lines(49, '-'));
    assert.deepEqual(held(screen), lines(49, '-'));
  });

  it('keeps the lasting lines in the scrollback when a narrower window only just brings lines at the bottom of the screen to row 0', () => {
    const { screen, terminal, lasting } = afterHistory(10, 6);
    screen.resize(100);
    assert.deepEqual(screen.scrollback(), lasting, 'the lines fill the screen, the history above');
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(held(screen), [...lasting, ...lines(99, '/')]);
  });

  it('counts each lasting line from the top row after lines that reached above it were cleared', () => {
    const { screen, terminal, timers } = started();
    screen.resize(100);
    terminal.clear();
    for (const line of ['one', 'two', 'three']) terminal.print(line);
    terminal.redraw(lines(99, '/'));
    timers.fire();
    screen.resize(50);
    assert.deepEqual(screen.scrollback(), ['one', 'two', 'three'], 'the history went above');
    terminal.redraw(lines(49, '-'));
    assert.deepEqual(held(screen), ['one', 'two', 'three', ...lines(49, '-')]);
  });

  it('clears the lines without the move off the left edge when a narrower window rewraps them far below row 0', () => {
    const { screen, terminal, lasting } = afterHistory(10);
    screen.resize(100);
    const moves = movesOf(screen);
    terminal.print('foedrum serve: #14 opened pull request #3');
    assert.deepEqual(moves, ['0,-5']);
    assert.deepEqual(held(screen), [...lasting, 'foedrum serve: #14 opened pull request #3']);
  });

  it('leaves no copy of the lines when the window grows taller and then narrower', () => {
    const { screen, terminal } = afterHistory(3, 5);
    screen.stream.rows = 30;
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assertRedrawnAt100(screen);
  });

  it('leaves no copy of the lines when lasting lines filled a short window that grew taller before the lines were drawn, then got narrower', () => {
    const { screen, terminal, timers } = recorded(185, 2);
    for (const line of history(40)) terminal.print(line);
    screen.grow(30);
    terminal.redraw(lines(130));
    timers.fire();
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assertRedrawnAt100(screen);
  });

  it('leaves no copy of the lines when a three-row window that lasting lines filled grew taller before the lines were drawn, then got narrower', () => {
    const { screen, terminal, timers } = recorded(185, 3);
    for (const line of history(40)) terminal.print(line);
    screen.grow(30);
    terminal.redraw(lines(130));
    timers.fire();
    screen.resize(100);
    assert.equal(
      screen.scrollback().at(-1),
      lines(130)[0]?.slice(0, 100),
      'one row of the lines went above the screen',
    );
    terminal.redraw(lines(99, '/'));
    assertRedrawnAt100(screen);
  });

  it('keeps the lasting lines in the scrollback when the height of the window is not known and a narrower window wraps no line', () => {
    const { screen, terminal, timers, writes } = recorded(185);
    screen.stream.rows = undefined;
    const lasting = history(40);
    for (const line of lasting) terminal.print(line);
    terminal.redraw([batchLine(12, 130)]);
    timers.fire();
    screen.resize(140);
    writes.length = 0;
    terminal.redraw([batchLine(12, 130, '/')]);
    assert.deepEqual(scrollbackClears(writes), []);
    assert.deepEqual(held(screen), [...lasting, batchLine(12, 130, '/')]);
  });
});

describe('liveLinesTerminal: the resize handlers on the stream (#1993)', () => {
  it('adds its listener to the stream once, however often it draws and takes a handler', () => {
    const { screen, terminal } = recorded(185);
    let added = 0;
    const on = screen.stream.on;
    screen.stream.on = (event, handler) => {
      added += 1;
      return on(event, handler);
    };
    terminal.onResize(() => {});
    terminal.redraw(lines(130));
    terminal.redraw(lines(130, '/'));
    terminal.onResize(() => {});
    assert.equal(added, 1);
  });

  it('counts a resize between the last handler stopping and the lines being cleared', () => {
    const { screen, terminal } = started();
    terminal.onResize(() => {})();
    assert.equal(screen.handlers.size, 1);
    screen.resize(100);
    terminal.clear();
    assert.deepEqual(held(screen), []);
  });

  it('counts a resize between the last handler stopping and one live line being cleared', () => {
    const { screen, terminal } = recorded(185);
    terminal.redraw([batchLine(12, 150)]);
    terminal.onResize(() => {})();
    screen.resize(100);
    terminal.clear();
    assert.deepEqual(held(screen), []);
  });

  it('drops its listener when the lines are cleared and no handler is left', () => {
    const { screen, terminal } = started();
    terminal.onResize(() => {})();
    terminal.clear();
    assert.equal(screen.handlers.size, 0);
  });

  it('keeps its listener when the lines are cleared and a handler is left', () => {
    const { screen, terminal } = started();
    terminal.onResize(() => {});
    terminal.clear();
    assert.equal(screen.handlers.size, 1);
  });

  it('has the lines know the window got narrower before a handler that draws them again runs', () => {
    const { screen, terminal } = started();
    terminal.onResize(() => {
      terminal.redraw(lines(99, '/'));
    });
    screen.resize(100);
    assert.deepEqual(held(screen), lines(99, '/'));
  });

  it('keeps its one listener on the stream while a handler is left, and drops it with the last', () => {
    const { screen, terminal } = recorded(185);
    const called: string[] = [];
    const stopFirst = terminal.onResize(() => called.push('first'));
    const stopSecond = terminal.onResize(() => called.push('second'));
    assert.equal(screen.handlers.size, 1);
    stopFirst();
    assert.equal(screen.handlers.size, 1);
    screen.resize(100);
    assert.deepEqual(called, ['second']);
    stopSecond();
    assert.equal(screen.handlers.size, 0);
  });

  it('does not call, in the same resize, a handler that another handler adds during it', () => {
    const { screen, terminal } = recorded(185);
    const called: string[] = [];
    terminal.onResize(() => {
      called.push('first');
      terminal.onResize(() => called.push('added'));
    });
    screen.resize(100);
    assert.deepEqual(called, ['first']);
  });

  it('listens again to a resize when it draws after its last handler stopped', () => {
    const { screen, terminal } = recorded(185);
    terminal.onResize(() => {})();
    terminal.redraw(lines(130));
    screen.resize(100);
    terminal.redraw(lines(99, '/'));
    assert.deepEqual(held(screen), lines(99, '/'));
  });
});
