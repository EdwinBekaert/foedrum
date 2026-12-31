// The text of each input of an attempt, untrusted: a file, a worktree's or the state branch's
// copy of an out doc, and the order's body and comments.

import { join } from 'node:path';
import { claimOrderOf } from '../engine/claim-order-of.ts';
import type { Batch } from '../engine/fold.ts';
import { UNREADABLE_FRONTMATTER, withoutHandover } from '../engine/handover.ts';
import { MAX_INPUT_BYTES } from '../engine/recipe-files.ts';
import { heardKey } from '../engine/session-resume.ts';
import { LEFT_OUT, outDocPath } from '../engine/state-branch.ts';
import { storedFieldsOf } from '../engine/succeeded-attempt.ts';
import { keptOutDocOf, type PlannedInput } from './attempt-inputs.ts';
import type { AttemptPlansOptions } from './attempt-plans-options.ts';
import type { PromptInput } from './prompt.ts';
import type { OutDocRead } from './runner.ts';

export function createInputTexts(
  options: Pick<
    AttemptPlansOptions,
    'state' | 'orderText' | 'orderCheck' | 'orderComments' | 'approval'
  >,
  { files, stateRoot }: { files: NonNullable<AttemptPlansOptions['files']>; stateRoot: string },
) {
  const { state } = options;

  /**
   * An out doc as a later prompt reads it: without its handover and with the `fields` the engine
   * stored for it, when it has some, or why it cannot.
   */
  const laterRead = (found: OutDocRead, fields?: Record<string, unknown>): OutDocRead => {
    if (found.kind !== 'text') return found;
    try {
      return { kind: 'text', text: withoutHandover(found.text, fields) };
    } catch {
      return { kind: 'unread', reason: UNREADABLE_FRONTMATTER };
    }
  };

  /**
   * The text of one input, untrusted. A rebuild has none for an input no copy holds any more or only
   * the state branch's left-out line holds: a proof runs with what it can make, and reads its source's
   * order as approved up to `approvedUpTo` too.
   */
  const textOf = async (
    batch: Batch,
    { name, source, read }: PlannedInput,
    rebuilding?: { approvedUpTo: string | undefined },
  ): Promise<string | undefined> => {
    // A lens's text was read, and held to the limit, when the brewer loaded.
    if (read.kind === 'text') return read.text;
    if (read.kind === 'order') {
      const text = await options.orderText(read);
      // The driver checked the issue before the attempt started, and its author can edit it since.
      // Asked after the read, so an edit the text holds is one the check sees. No comment is asked
      // about: `orderCommentsFor` leaves out each one the approval does not cover.
      const changes = await options.orderCheck?.(batch, undefined, {
        heardUpTo: 0,
        approvedUpTo: rebuilding?.approvedUpTo,
      });
      if (changes !== undefined) {
        throw new Error(
          `the input "${name}" was not read: the issue changed after it was approved, before the brewer read it`,
        );
      }
      // Anyone who can file an issue writes its body: it gets the limit of an input file.
      if (Buffer.byteLength(text, 'utf8') > MAX_INPUT_BYTES) {
        throw new Error(
          `the input "${name}" was not read: it is larger than ${MAX_INPUT_BYTES} bytes`,
        );
      }
      return text;
    }
    let file = files.read(read.path, MAX_INPUT_BYTES, read.root);
    // A read of the state branch itself has no other copy to fall back to.
    if (file.kind === 'missing' && source.kind === 'out-doc' && read.root !== stateRoot) {
      // The batch's worktrees were cleaned: the state branch's worktree keeps the doc.
      file = files.read(
        join(stateRoot, keptOutDocOf(batch, source.step)),
        MAX_INPUT_BYTES,
        stateRoot,
      );
      // The branch keeps a fixed line for an out doc it holds no more of; it is no input.
      if (file.kind === 'text' && file.text.startsWith(LEFT_OUT)) {
        file = {
          kind: 'unread',
          reason: 'its worktree is gone and the state branch kept only a placeholder',
        };
      }
    } else if (
      file.kind === 'text' &&
      (source.kind === 'out-doc' || source.kind === 'plan') &&
      read.root === stateRoot &&
      file.text.startsWith(LEFT_OUT)
    ) {
      // A rebuild reads the branch's copy directly, and the placeholder is no input there either.
      if (rebuilding !== undefined) return undefined;
      file = { kind: 'unread', reason: 'the state branch kept only a placeholder' };
    }
    if (rebuilding !== undefined && file.kind === 'missing') return undefined;
    const found =
      source.kind === 'out-doc'
        ? laterRead(file, storedFieldsOf(batch, source.step))
        : source.kind === 'plan'
          ? laterRead(file)
          : file;
    switch (found.kind) {
      case 'text':
        return found.text;
      case 'missing':
        throw new Error(`the input "${name}" was not read: it is missing`);
      case 'unread':
        throw new Error(`the input "${name}" was not read: ${found.reason}`);
      default: {
        const unhandled: never = found;
        throw new Error(`Unhandled read ${JSON.stringify(unhandled)}`);
      }
    }
  };

  /**
   * The comments that follow the order's body, each an input of its own under its name: on its
   * issue, and for a claimed order on its Brewery issue once that is open. A claimed issue's are
   * those its approval approved, none without one; a Brewery issue's its maintainers'. With the body
   * they are one input's worth of text, so a thread past it fails the attempt rather than losing a
   * decision. `until` cuts each issue at its mark, as an attempt that heard them up to it did, and
   * `before` keeps the comments made by then whatever the mark.
   */
  const orderCommentsFor = async (
    name: string,
    batch: Batch,
    {
      body,
      heard,
      until,
      before,
    }:
      | {
          body: string;
          heard?: never;
          until?: ReadonlyMap<string, number>;
          before?: number | undefined;
        }
      | { body?: never; heard: ReadonlyMap<string, number>; until?: never; before?: never },
  ): Promise<PromptInput[]> => {
    const { issue, repo } = batch;
    const brewery = repo === undefined ? undefined : claimOrderOf(state(), batch.id).issue;
    const read = await options.orderComments([
      repo === undefined
        ? { issue }
        : { issue, repo, approved: (await options.approval?.(batch)) ?? null },
      ...(brewery === undefined ? [] : [{ issue: brewery }]),
    ]);
    // A resumed session holds what it was told: only what it was not counts, and is added.
    const comments =
      heard !== undefined
        ? read.filter((comment) => comment.id > (heard.get(heardKey(comment)) ?? 0))
        : until === undefined
          ? read
          : read.filter(
              (comment) =>
                comment.id <= (until.get(heardKey(comment)) ?? 0) ||
                (before !== undefined && Date.parse(comment.at) <= before),
            );
    const bytes = comments.reduce(
      (sum, { text }) => sum + Buffer.byteLength(text, 'utf8'),
      Buffer.byteLength(body ?? '', 'utf8'),
    );
    if (bytes > MAX_INPUT_BYTES) {
      const what =
        body === undefined
          ? `its ${comments.length} comments made since`
          : `its body and ${comments.length} comments`;
      throw new Error(
        `the input "${name}" was not read: ${what} are larger than ${MAX_INPUT_BYTES} bytes`,
      );
    }
    return comments.map(({ id, text, ...rest }) => ({
      name,
      source: { kind: 'comment', comment: id, ...rest },
      text,
    }));
  };

  /**
   * An input of a past attempt as a rebuild reads it: an out doc or the plan is the state branch's
   * copy, since the worktree that held it may be gone.
   */
  const keptInput = (batch: Batch, input: PlannedInput): PlannedInput => {
    const { source } = input;
    const kept =
      source.kind === 'out-doc'
        ? keptOutDocOf(batch, source.step)
        : source.kind === 'plan'
          ? outDocPath({ batchId: batch.id, stepId: source.step, attempt: source.attempt })
          : undefined;
    return kept === undefined
      ? input
      : { ...input, read: { kind: 'file', path: join(stateRoot, kept), root: stateRoot } };
  };

  return { laterRead, textOf, orderCommentsFor, keptInput };
}
