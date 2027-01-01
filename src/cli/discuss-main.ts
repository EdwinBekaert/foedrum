// `foedrum discuss <issue>` on the real machine: a claude session that talks one ticket through
// with the engineer, the Barkeeper's session bound to that ticket
// (docs/design/humans/barkeeper.md).

import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { barkeeperEnv, discussionEnv, discussionSettings } from '../brewers/barkeeper-session.ts';
import { barkeeperArgs, barkeeperTools } from '../brewers/claude/barkeeper.ts';
import { commentAsks, isSubOrder, readMark } from '../engine/talk.ts';
import { targetNamed } from '../engine/talk-text.ts';
import { sameRepo } from '../engine/task-tree.ts';
import { githubTalkDesk } from '../github/talk-desk.ts';
import { pathInside } from '../platform/paths.ts';
import { stopOnSignals } from '../platform/processes.ts';
import type { OrderTarget } from '../schemas/commands.ts';
import { openSessionFolder } from '../workspace/barkeeper-checkouts.ts';
import { runGitWith } from '../workspace/git.ts';
import {
  type BarkeeperRun,
  checkoutSection,
  claudeRefusal,
  HELD_READ_MS,
  instructionsOf,
  logOf,
  modelAndEffort,
  noTerminal,
  openWindow,
  repositorySources,
  said,
  sessionClient,
  sessionFiles,
  shellOf,
  stoppedBeforeOpen,
  trust,
  writeSettings,
} from './barkeeper-main.ts';
import { placeOf } from './commands.ts';
import type { CliResult } from './run.ts';
import { readBreweryConfig, workRootOfFiles } from './serve-config.ts';
import { listenWhileServing } from './serve-shell.ts';
import { ticketName, ticketText, writeBinding } from './talk-commands.ts';

// Foedrum's own words: claude takes it as the engineer's, so it holds no text of the ticket.
const FIRST_MESSAGE =
  'Open the talk: say in a few plain words what the ticket asks and what it leaves open, then ask your first question.';

const BREWER = 'barkeeper-discussion';

/** Runs `foedrum discuss <target>` in the Brewery checkout `cwd`, until the engineer ends claude. */
export const discussFromCheckout = async (
  cwd: string,
  target: OrderTarget,
  run: BarkeeperRun,
): Promise<CliResult> => {
  const { issue, alias } = target;
  // Without a `#` first, which a shell reads as a comment.
  const words: [string, string] = [
    'discuss',
    alias === undefined ? `${issue}` : `${alias}#${issue}`,
  ];
  if (run.newWindow) return openWindow(cwd, run, words);
  const refused = noTerminal(run, words);
  if (refused !== undefined) return refused;
  const ends = (exitCode: number, line: string) => said('discuss', exitCode, line);
  const { shell, resolve } = shellOf(run);

  const { readText, files } = sessionFiles(cwd);
  const config = readBreweryConfig(files.config, cwd);
  const { brewery } = config;
  const workRoot = workRootOfFiles(files, shell.home);
  if (brewery === undefined || workRoot === undefined) {
    return ends(1, 'name the Brewery in foedrum.jsonc and check .foedrum/local.jsonc');
  }
  // The session is denied this folder by a path rule, which must name it and no checkout.
  if (/[*?[{]/.test(cwd) || pathInside(cwd, join(workRoot, 'discuss')) !== undefined) {
    return ends(
      1,
      'no rule can keep the session out of this folder: its path may hold no *, ?, [ or {, and the work root may not lie inside it',
    );
  }
  const instructions = instructionsOf(cwd, BREWER);
  if (config.turnedOff?.brewers?.includes(BREWER) === true) {
    return ends(1, `foedrum.jsonc: turnedOff names the brewer ${BREWER}, so no discussion opens`);
  }
  const place = placeOf(alias, config);
  if ('refused' in place) return ends(1, place.refused);
  const { host, repo } = place;
  const order = { issue, ...(repo === undefined ? {} : { repo }) };
  const name = ticketName(order, config);
  const { model, effort, agentSettings } = modelAndEffort(cwd, config, readText('models.jsonc'));
  const claude = resolve('claude');
  if (claude === undefined) return ends(1, 'claude is not on the PATH');
  const env = barkeeperEnv(run.env, shell.platform);
  const sources = [
    { repo: brewery, clone: cwd, base: 'HEAD', asIs: true },
    ...repositorySources(config, files, shell.home),
  ];

  // As the Barkeeper's session: listened for before the first process starts.
  const listening = listenWhileServing(shell.signals);
  try {
    const stopped = stopOnSignals(listening.listen);
    const options = { cwd, env, signal: stopped };
    const old = await claudeRefusal(claude, options, 'discuss', run.exec);
    if (stopped.aborted) return stoppedBeforeOpen('discuss');
    if (old !== undefined) return ends(1, old);
    const until = AbortSignal.any([stopped, shell.deadline(HELD_READ_MS)]);
    const desk = githubTalkDesk(sessionClient(cwd, config, until, run.exec));
    const ticket = await desk.ticket(host, issue);
    if (ticket === undefined || ticket.pullRequest) {
      return ends(1, `GitHub has no ticket ${name}`);
    }
    const visibility = await desk.visibility(host);
    const { state } = await logOf(cwd);
    // A Brewery issue's first line names the target repository it is about.
    const named =
      repo === undefined ? targetNamed(ticket.body, Object.keys(config.repositories)) : undefined;
    const wanted = sources.filter((source) =>
      [host, named].some((each) => each !== undefined && sameRepo(each, source.repo)),
    );
    const folder = await openSessionFolder(runGitWith(run.exec), workRoot, sources, {
      kind: 'discuss',
      wanted,
    });
    try {
      const checkouts = await folder.addCheckouts(stopped, (line) =>
        shell.say(`foedrum discuss: ${line}`),
      );
      const talkFile = join(folder.path, 'talk.json');
      // `done` asks before it takes needs-refinement off, and takes it off only where it asked.
      const subOrder = isSubOrder(state, order, ticket.labels, brewery);
      writeBinding(talkFile, { ...order, mark: readMark(ticket.title, ticket.body), subOrder });
      const webAccess = config.webAccess ?? true;
      const settings = discussionSettings({
        webAccess,
        commentAsks: commentAsks(visibility, named !== undefined),
        doneAsks: subOrder,
        brewery: cwd,
        checkouts: checkouts.map(({ path }) => path),
        agentSettings,
      });
      const settingsFile = writeSettings(folder.path, settings);
      const promptFile = join(folder.path, 'prompt.md');
      const sections = [
        instructions,
        checkoutSection(checkouts),
        `## The ticket\n\n${ticketText(name, ticket)}`,
      ];
      if (stopped.aborted) return stoppedBeforeOpen('discuss');
      writeFileSync(promptFile, `${sections.join('\n\n')}\n`);
      shell.say(trust('discuss'));
      const args = barkeeperArgs({
        model,
        effort,
        tools: barkeeperTools(webAccess),
        settingsFile,
        promptFile,
        mode: 'default',
        first: FIRST_MESSAGE,
      });
      const inside = discussionEnv(env, talkFile);
      const exitCode = await shell.claude(claude, args, cwd, inside);
      return { exitCode, stdout: '', stderr: '' };
    } finally {
      await folder.remove();
    }
  } finally {
    listening.stop();
  }
};
